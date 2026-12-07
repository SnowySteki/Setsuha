// Lightweight `--pdf-worker` helper process and worker-pool manager.
// Because PDFium locks inside one OS process, Setsuha runs background Fit-page
// pre-rendering in separate short-lived helper processes so foreground page turns
// never block and multi-core CPUs decode heavy pages in parallel.

use crate::book_io::TempFileGuard;
use crate::pdf::{bind_pdfium, render_fit_packet_on_doc, render_zoom_packet_on_doc};
use std::ffi::OsStr;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

#[cfg(target_os = "windows")]
struct WorkerJobObject(isize);

#[cfg(target_os = "windows")]
impl WorkerJobObject {
    fn global() -> Option<&'static Self> {
        static JOB: OnceLock<Option<WorkerJobObject>> = OnceLock::new();
        JOB.get_or_init(Self::create).as_ref()
    }

    fn create() -> Option<Self> {
        use std::mem::size_of;
        use windows::Win32::System::JobObjects::{
            CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };

        // SAFETY: Creates an anonymous Windows Job Object with kill-on-close so helper
        // `--pdf-worker` processes never outlive the parent process even on abrupt termination.
        unsafe {
            let job = CreateJobObjectW(None, None).ok()?;
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                (&raw const info).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
            .is_err()
            {
                let _ = windows::Win32::Foundation::CloseHandle(job);
                return None;
            }
            Some(Self(job.0 as isize))
        }
    }

    fn assign_child(&self, child: &Child) {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::System::JobObjects::AssignProcessToJobObject;

        let job = HANDLE(self.0 as *mut std::ffi::c_void);
        let proc_handle = HANDLE(child.as_raw_handle());
        // SAFETY: Both handles are valid OS handles owned by this process / `child`.
        let _ = unsafe { AssignProcessToJobObject(job, proc_handle) };
    }
}

const WORKER_FLAG: &str = "--pdf-worker";
const WORKER_MAGIC_OK: &[u8; 8] = b"PGWRK01\0";
const WORKER_MAGIC_ERR: &[u8; 8] = b"PGERR01\0";
const WORKER_IDLE_TIMEOUT: Duration = Duration::from_secs(4);
const WORKER_REAP_INTERVAL: Duration = Duration::from_secs(2);
const WORKER_SHUTDOWN_GRACE: Duration = Duration::from_millis(250);
const WORKER_SHUTDOWN_POLL: Duration = Duration::from_millis(10);

const OP_OPEN: u8 = 1;
const OP_RENDER_FIT: u8 = 2;
const OP_SHUTDOWN: u8 = 3;
const OP_RENDER_ZOOM: u8 = 4;
const OP_RENDER_THUMB: u8 = 5;

const REPLY_OK: u8 = 0;
const REPLY_ERR: u8 = 1;

/// Returns true and runs the headless background PDF worker loop when launched with `--pdf-worker`.
pub fn maybe_run_pdf_worker() -> bool {
    let is_worker = std::env::args_os()
        .nth(1)
        .as_deref()
        == Some(OsStr::new(WORKER_FLAG));
    if !is_worker {
        return false;
    }

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = BufWriter::new(stdout.lock());

    let pdfium = match bind_pdfium() {
        Ok(instance) => instance,
        Err(err) => {
            let _ = writer.write_all(WORKER_MAGIC_ERR);
            let _ = write_bytes_u32(&mut writer, err.as_bytes());
            let _ = writer.flush();
            return true;
        }
    };

    if writer.write_all(WORKER_MAGIC_OK).is_err() || writer.flush().is_err() {
        return true;
    }

    let _ = serve_worker_io(&pdfium, &mut reader, &mut writer);
    true
}

/// Processes binary Open/RenderFit/Shutdown commands from `reader` onto `writer`.
pub(crate) fn serve_worker_io<R: Read, W: Write>(
    pdfium: &pdfium_render::prelude::Pdfium,
    reader: &mut R,
    writer: &mut W,
) -> io::Result<()> {
    let mut active_doc_id: u32 = 0;
    let mut active_doc: Option<pdfium_render::prelude::PdfDocument<'_>> = None;

    loop {
        let mut op_buf = [0u8; 1];
        match reader.read_exact(&mut op_buf) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::UnexpectedEof => {
                // Parent closed stdin or exited; exit cleanly so workers never linger.
                break;
            }
            Err(err) => return Err(err),
        }

        match op_buf[0] {
            OP_OPEN => {
                let doc_id = read_u32_le(reader)?;
                let path_bytes = read_len_prefixed_bytes(reader, 32 * 1024)?;
                let path_str = String::from_utf8_lossy(&path_bytes).into_owned();

                active_doc = None;
                active_doc_id = 0;

                match pdfium.load_pdf_from_file(Path::new(&path_str), None) {
                    Ok(doc) => {
                        active_doc_id = doc_id;
                        active_doc = Some(doc);
                        write_worker_reply(writer, REPLY_OK, false, &[])?;
                    }
                    Err(err) => {
                        let msg = format!("Worker could not open PDF: {err}");
                        write_worker_reply(writer, REPLY_ERR, false, msg.as_bytes())?;
                    }
                }
            }
            OP_RENDER_FIT => {
                let doc_id = read_u32_le(reader)?;
                let page_index = read_u32_le(reader)?;
                let fit_width = read_f32_le(reader)?;
                let fit_height = read_f32_le(reader)?;
                let dpr = read_f32_le(reader)?;

                let render_res = if active_doc_id != doc_id {
                    Err("Worker does not have that PDF open.".to_string())
                } else if let Some(doc) = active_doc.as_ref() {
                    render_fit_packet_on_doc(doc, page_index, fit_width, fit_height, dpr)
                } else {
                    Err("Worker has no PDF loaded.".to_string())
                };

                match render_res {
                    Ok((packet, is_slow)) => {
                        write_worker_reply(writer, REPLY_OK, is_slow, &packet)?;
                    }
                    Err(err) => {
                        write_worker_reply(writer, REPLY_ERR, false, err.as_bytes())?;
                    }
                }
            }
            OP_RENDER_ZOOM => {
                let doc_id = read_u32_le(reader)?;
                let page_index = read_u32_le(reader)?;
                let css_scale = read_f32_le(reader)?;
                let dpr = read_f32_le(reader)?;

                let render_res = if active_doc_id != doc_id {
                    Err("Worker does not have that PDF open.".to_string())
                } else if let Some(doc) = active_doc.as_ref() {
                    render_zoom_packet_on_doc(doc, page_index, css_scale, dpr)
                } else {
                    Err("Worker has no PDF loaded.".to_string())
                };

                match render_res {
                    Ok((packet, is_slow)) => {
                        write_worker_reply(writer, REPLY_OK, is_slow, &packet)?;
                    }
                    Err(err) => {
                        write_worker_reply(writer, REPLY_ERR, false, err.as_bytes())?;
                    }
                }
            }
            OP_RENDER_THUMB => {
                let doc_id = read_u32_le(reader)?;
                let page_index = read_u32_le(reader)?;
                let max_dim = read_u32_le(reader)?;

                let render_res = if active_doc_id != doc_id {
                    Err("Worker does not have that PDF open.".to_string())
                } else if let Some(doc) = active_doc.as_ref() {
                    crate::pdf::render_thumb_jpeg_on_doc(doc, page_index, max_dim)
                } else {
                    Err("Worker has no PDF loaded.".to_string())
                };

                match render_res {
                    Ok(jpeg) => {
                        write_worker_reply(writer, REPLY_OK, false, &jpeg)?;
                    }
                    Err(err) => {
                        write_worker_reply(writer, REPLY_ERR, false, err.as_bytes())?;
                    }
                }
            }
            OP_SHUTDOWN => {
                active_doc = None;
                break;
            }
            other => {
                let msg = format!("Unknown PDF worker command: {other}");
                write_worker_reply(writer, REPLY_ERR, false, msg.as_bytes())?;
                break;
            }
        }
    }

    drop(active_doc);
    Ok(())
}

fn read_u32_le<R: Read>(reader: &mut R) -> io::Result<u32> {
    let mut buf = [0u8; 4];
    reader.read_exact(&mut buf)?;
    Ok(u32::from_le_bytes(buf))
}

fn read_f32_le<R: Read>(reader: &mut R) -> io::Result<f32> {
    let mut buf = [0u8; 4];
    reader.read_exact(&mut buf)?;
    Ok(f32::from_le_bytes(buf))
}

fn read_len_prefixed_bytes<R: Read>(reader: &mut R, max_len: usize) -> io::Result<Vec<u8>> {
    let len = read_u32_le(reader)? as usize;
    if len > max_len {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Worker frame length exceeded safety limit.",
        ));
    }
    let mut data = vec![0u8; len];
    reader.read_exact(&mut data)?;
    Ok(data)
}

fn write_bytes_u32<W: Write>(writer: &mut W, bytes: &[u8]) -> io::Result<()> {
    let len = u32::try_from(bytes.len()).map_err(|_| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "Worker payload exceeded 4 GiB framing limit.",
        )
    })?;
    writer.write_all(&len.to_le_bytes())?;
    writer.write_all(bytes)?;
    Ok(())
}

fn write_worker_reply<W: Write>(
    writer: &mut W,
    status: u8,
    is_slow: bool,
    payload: &[u8],
) -> io::Result<()> {
    writer.write_all(&[status, u8::from(is_slow)])?;
    write_bytes_u32(writer, payload)?;
    writer.flush()
}

struct WorkerClient {
    child: Child,
    stdin: BufWriter<ChildStdin>,
    stdout: BufReader<ChildStdout>,
    loaded_doc_id: u32,
    loaded_path: Option<PathBuf>,
    last_used: Instant,
}

impl WorkerClient {
    fn spawn(exe_path: &Path) -> Result<Self, String> {
        let mut cmd = Command::new(exe_path);
        cmd.arg(WORKER_FLAG)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
            cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
        }

        let mut child = cmd
            .spawn()
            .map_err(|err| format!("Could not launch PDF worker process: {err}"))?;
        #[cfg(target_os = "windows")]
        if let Some(job) = WorkerJobObject::global() {
            job.assign_child(&child);
        }
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "PDF worker stdin pipe missing.".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "PDF worker stdout pipe missing.".to_string())?;

        let mut client = Self {
            child,
            stdin: BufWriter::new(stdin),
            stdout: BufReader::new(stdout),
            loaded_doc_id: 0,
            loaded_path: None,
            last_used: Instant::now(),
        };

        let mut magic = [0u8; 8];
        if let Err(err) = client.stdout.read_exact(&mut magic) {
            client.shutdown_and_wait();
            return Err(format!("PDF worker failed startup handshake: {err}"));
        }
        if &magic == WORKER_MAGIC_ERR {
            let msg_bytes = read_len_prefixed_bytes(&mut client.stdout, 16 * 1024).unwrap_or_default();
            client.shutdown_and_wait();
            return Err(String::from_utf8_lossy(&msg_bytes).into_owned());
        }
        if &magic != WORKER_MAGIC_OK {
            client.shutdown_and_wait();
            return Err("Unexpected startup header from PDF worker.".to_string());
        }

        Ok(client)
    }

    fn ensure_doc_open(&mut self, doc_id: u32, path: &Path) -> Result<(), String> {
        if self.loaded_doc_id == doc_id && self.loaded_path.as_deref() == Some(path) {
            return Ok(());
        }

        let path_str = path.to_string_lossy();
        self.stdin
            .write_all(&[OP_OPEN])
            .and_then(|()| self.stdin.write_all(&doc_id.to_le_bytes()))
            .and_then(|()| write_bytes_u32(&mut self.stdin, path_str.as_bytes()))
            .and_then(|()| self.stdin.flush())
            .map_err(|err| format!("Failed sending Open to PDF worker: {err}"))?;

        let (status, _, payload) = read_worker_reply(&mut self.stdout)?;
        if status != REPLY_OK {
            self.loaded_doc_id = 0;
            self.loaded_path = None;
            return Err(String::from_utf8_lossy(&payload).into_owned());
        }

        self.loaded_doc_id = doc_id;
        self.loaded_path = Some(path.to_path_buf());
        Ok(())
    }

    fn render_fit(
        &mut self,
        doc_id: u32,
        page_index: u32,
        fit_width: f32,
        fit_height: f32,
        dpr: f32,
    ) -> Result<(Vec<u8>, bool), String> {
        self.stdin
            .write_all(&[OP_RENDER_FIT])
            .and_then(|()| self.stdin.write_all(&doc_id.to_le_bytes()))
            .and_then(|()| self.stdin.write_all(&page_index.to_le_bytes()))
            .and_then(|()| self.stdin.write_all(&fit_width.to_le_bytes()))
            .and_then(|()| self.stdin.write_all(&fit_height.to_le_bytes()))
            .and_then(|()| self.stdin.write_all(&dpr.to_le_bytes()))
            .and_then(|()| self.stdin.flush())
            .map_err(|err| format!("Failed sending RenderFit to PDF worker: {err}"))?;

        let (status, is_slow, payload) = read_worker_reply(&mut self.stdout)?;
        if status != REPLY_OK {
            return Err(String::from_utf8_lossy(&payload).into_owned());
        }

        self.last_used = Instant::now();
        Ok((payload, is_slow))
    }

    fn render_zoom(
        &mut self,
        doc_id: u32,
        page_index: u32,
        css_scale: f32,
        dpr: f32,
    ) -> Result<(Vec<u8>, bool), String> {
        self.stdin
            .write_all(&[OP_RENDER_ZOOM])
            .and_then(|()| self.stdin.write_all(&doc_id.to_le_bytes()))
            .and_then(|()| self.stdin.write_all(&page_index.to_le_bytes()))
            .and_then(|()| self.stdin.write_all(&css_scale.to_le_bytes()))
            .and_then(|()| self.stdin.write_all(&dpr.to_le_bytes()))
            .and_then(|()| self.stdin.flush())
            .map_err(|err| format!("Failed sending RenderZoom to PDF worker: {err}"))?;

        let (status, is_slow, payload) = read_worker_reply(&mut self.stdout)?;
        if status != REPLY_OK {
            return Err(String::from_utf8_lossy(&payload).into_owned());
        }

        self.last_used = Instant::now();
        Ok((payload, is_slow))
    }

    fn render_thumb(
        &mut self,
        doc_id: u32,
        page_index: u32,
        max_dim: u32,
    ) -> Result<Vec<u8>, String> {
        self.stdin
            .write_all(&[OP_RENDER_THUMB])
            .and_then(|()| self.stdin.write_all(&doc_id.to_le_bytes()))
            .and_then(|()| self.stdin.write_all(&page_index.to_le_bytes()))
            .and_then(|()| self.stdin.write_all(&max_dim.to_le_bytes()))
            .and_then(|()| self.stdin.flush())
            .map_err(|err| format!("Failed sending RenderThumb to PDF worker: {err}"))?;

        let (status, _, payload) = read_worker_reply(&mut self.stdout)?;
        if status != REPLY_OK {
            return Err(String::from_utf8_lossy(&payload).into_owned());
        }

        self.last_used = Instant::now();
        Ok(payload)
    }

    fn shutdown_and_wait(mut self) {
        let sent_shutdown = self.stdin.write_all(&[OP_SHUTDOWN]).is_ok()
            && self.stdin.flush().is_ok();
        drop(self.stdin);
        drop(self.stdout);
        if sent_shutdown {
            let deadline = Instant::now() + WORKER_SHUTDOWN_GRACE;
            loop {
                match self.child.try_wait() {
                    Ok(Some(_)) => return,
                    Ok(None) => {
                        let now = Instant::now();
                        if now >= deadline {
                            break;
                        }
                        std::thread::sleep(WORKER_SHUTDOWN_POLL.min(deadline - now));
                    }
                    Err(_) => break,
                }
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn read_worker_reply<R: Read>(reader: &mut R) -> Result<(u8, bool, Vec<u8>), String> {
    let mut header = [0u8; 2];
    reader
        .read_exact(&mut header)
        .map_err(|err| format!("Failed reading PDF worker reply header: {err}"))?;
    let payload = read_len_prefixed_bytes(reader, 256 * 1024 * 1024)
        .map_err(|err| format!("Failed reading PDF worker reply body: {err}"))?;
    Ok((header[0], header[1] != 0, payload))
}

#[derive(Clone)]
struct ActiveDocRef {
    doc_id: u32,
    path: PathBuf,
    // Keeps streamed temporary PDFs alive on disk while any background worker reads them.
    _temp_guard: Option<Arc<TempFileGuard>>,
}

struct PoolInner {
    shutdown: bool,
    worker_exe: Option<PathBuf>,
    max_workers: usize,
    max_closed_doc_id: u32,
    active_doc: Option<ActiveDocRef>,
    idle_workers: Vec<WorkerClient>,
    total_spawned: usize,
}

impl PoolInner {
    fn should_accept_spawned_worker(&self, doc_id: u32) -> bool {
        !self.shutdown
            && self
                .active_doc
                .as_ref()
                .is_some_and(|active| active.doc_id == doc_id)
    }
}

/// Manages a dynamic pool of helper `--pdf-worker` processes that pre-render Fit pages
/// in parallel across CPU cores and automatically close once background caching settles.
pub(crate) struct BgWorkerPool {
    pair: Arc<(Mutex<PoolInner>, Condvar)>,
    reaper_handle: Option<std::thread::JoinHandle<()>>,
}

impl BgWorkerPool {
    pub fn new() -> Self {
        let cores = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4);
        let max_workers = (cores / 2).clamp(2, 6);
        let worker_exe = detect_worker_exe();

        let inner = PoolInner {
            shutdown: false,
            worker_exe,
            max_workers,
            max_closed_doc_id: 0,
            active_doc: None,
            idle_workers: Vec::new(),
            total_spawned: 0,
        };
        let pair = Arc::new((Mutex::new(inner), Condvar::new()));
        let reaper_pair = Arc::clone(&pair);

        let reaper_handle = std::thread::Builder::new()
            .name("setsuha-pdf-reaper".to_string())
            .spawn(move || idle_reaper_loop(reaper_pair))
            .ok();

        Self {
            pair,
            reaper_handle,
        }
    }

    pub fn concurrency(&self) -> usize {
        let Ok(guard) = self.pair.0.lock() else {
            return 1;
        };
        if guard.worker_exe.is_some() {
            guard.max_workers
        } else {
            1
        }
    }

    pub fn is_supported(&self) -> bool {
        self.pair
            .0
            .lock()
            .map(|g| g.worker_exe.is_some())
            .unwrap_or(false)
    }

    pub fn set_active_doc(
        &self,
        doc_id: u32,
        path: PathBuf,
        temp_guard: Option<Arc<TempFileGuard>>,
    ) {
        let (workers_to_close, previous_doc) = {
            let (lock, condvar) = &*self.pair;
            let Ok(mut guard) = lock.lock() else {
                return;
            };
            // Ignore opens whose doc_id was already closed before `set_active_doc` ran.
            if doc_id <= guard.max_closed_doc_id {
                return;
            }
            if let Some(ref current) = guard.active_doc
                && current.doc_id > doc_id
            {
                return;
            }
            let previous_doc = guard.active_doc.replace(ActiveDocRef {
                doc_id,
                path,
                _temp_guard: temp_guard,
            });
            guard.total_spawned = guard.total_spawned.saturating_sub(guard.idle_workers.len());
            let drained = std::mem::take(&mut guard.idle_workers);
            condvar.notify_all();
            (drained, previous_doc)
        };

        for worker in workers_to_close {
            worker.shutdown_and_wait();
        }
        // On Windows, a worker still holding the streamed temp PDF open blocks deletion,
        // so release the temp-file guard only after idle workers have exited.
        drop(previous_doc);
    }

    pub fn clear_active_doc(&self, doc_id: u32) {
        let (workers_to_close, previous_doc) = {
            let (lock, condvar) = &*self.pair;
            let Ok(mut guard) = lock.lock() else {
                return;
            };
            guard.max_closed_doc_id = guard.max_closed_doc_id.max(doc_id);
            if let Some(ref current) = guard.active_doc
                && current.doc_id > doc_id
            {
                return;
            }
            let previous_doc = guard.active_doc.take();
            guard.total_spawned = guard.total_spawned.saturating_sub(guard.idle_workers.len());
            let drained = std::mem::take(&mut guard.idle_workers);
            condvar.notify_all();
            (drained, previous_doc)
        };

        for worker in workers_to_close {
            worker.shutdown_and_wait();
        }
        // Release the temp-file guard only after idle workers have exited so Windows deletes succeed.
        drop(previous_doc);
    }

    /// Renders one Fit page using a background helper process.
    /// Returns `Ok(None)` if the document was closed/superseded or worker spawning is unavailable.
    pub fn render_fit_page(
        &self,
        doc_id: u32,
        page_index: u32,
        fit_width: f32,
        fit_height: f32,
        dpr: f32,
    ) -> Result<Option<(Vec<u8>, bool)>, String> {
        let (mut worker, active_doc) = match self.acquire_worker(doc_id)? {
            Some(pair) => pair,
            None => return Ok(None),
        };

        let render_res = worker
            .ensure_doc_open(active_doc.doc_id, &active_doc.path)
            .and_then(|()| worker.render_fit(doc_id, page_index, fit_width, fit_height, dpr));

        // Keep `_temp_guard` alive until after `render_fit` completes, then return worker cleanly.
        let keep_alive = render_res.is_ok();
        self.release_worker(worker, doc_id, keep_alive);
        drop(active_doc);

        match render_res {
            Ok((packet, is_slow)) => Ok(Some((packet, is_slow))),
            Err(err) => Err(err),
        }
    }

    /// Renders one zoomed page using a background helper process for current-page prewarming.
    /// Returns `Ok(None)` if the document was closed/superseded or worker spawning is unavailable.
    pub fn render_zoom_page(
        &self,
        doc_id: u32,
        page_index: u32,
        css_scale: f32,
        dpr: f32,
    ) -> Result<Option<(Vec<u8>, bool)>, String> {
        let (mut worker, active_doc) = match self.acquire_worker(doc_id)? {
            Some(pair) => pair,
            None => return Ok(None),
        };

        let render_res = worker
            .ensure_doc_open(active_doc.doc_id, &active_doc.path)
            .and_then(|()| worker.render_zoom(doc_id, page_index, css_scale, dpr));

        // Keep `_temp_guard` alive until after `render_zoom` completes, then return worker cleanly.
        let keep_alive = render_res.is_ok();
        self.release_worker(worker, doc_id, keep_alive);
        drop(active_doc);

        match render_res {
            Ok((packet, is_slow)) => Ok(Some((packet, is_slow))),
            Err(err) => Err(err),
        }
    }

    /// Renders one small JPEG thumbnail using a background helper process.
    pub fn render_thumb_page(
        &self,
        doc_id: u32,
        page_index: u32,
        max_dim: u32,
    ) -> Result<Option<Vec<u8>>, String> {
        let (mut worker, active_doc) = match self.acquire_worker(doc_id)? {
            Some(pair) => pair,
            None => return Ok(None),
        };

        let render_res = worker
            .ensure_doc_open(active_doc.doc_id, &active_doc.path)
            .and_then(|()| worker.render_thumb(doc_id, page_index, max_dim));

        let keep_alive = render_res.is_ok();
        self.release_worker(worker, doc_id, keep_alive);
        drop(active_doc);

        match render_res {
            Ok(jpeg) => Ok(Some(jpeg)),
            Err(err) => Err(err),
        }
    }

    fn acquire_worker(&self, doc_id: u32) -> Result<Option<(WorkerClient, ActiveDocRef)>, String> {
        let (lock, condvar) = &*self.pair;
        let mut guard = lock
            .lock()
            .map_err(|_| "Background PDF pool lock poisoned.".to_string())?;

        loop {
            if guard.shutdown {
                return Ok(None);
            }
            let Some(active_doc) = guard.active_doc.clone() else {
                return Ok(None);
            };
            if active_doc.doc_id != doc_id {
                return Ok(None);
            }
            let Some(worker_exe) = guard.worker_exe.clone() else {
                return Ok(None);
            };

            if let Some(pos) = guard
                .idle_workers
                .iter()
                .rposition(|w| w.loaded_doc_id == doc_id)
            {
                let worker = guard.idle_workers.swap_remove(pos);
                return Ok(Some((worker, active_doc)));
            }

            if let Some(worker) = guard.idle_workers.pop() {
                return Ok(Some((worker, active_doc)));
            }

            if guard.total_spawned < guard.max_workers {
                guard.total_spawned += 1;
                drop(guard);

                match WorkerClient::spawn(&worker_exe) {
                    Ok(worker) => {
                        let accept = if let Ok(mut g) = lock.lock() {
                            if g.should_accept_spawned_worker(doc_id) {
                                true
                            } else {
                                g.total_spawned = g.total_spawned.saturating_sub(1);
                                condvar.notify_all();
                                false
                            }
                        } else {
                            false
                        };
                        if !accept {
                            worker.shutdown_and_wait();
                            return Ok(None);
                        }
                        return Ok(Some((worker, active_doc)));
                    }
                    Err(err) => {
                        if let Ok(mut g) = lock.lock() {
                            g.total_spawned = g.total_spawned.saturating_sub(1);
                            condvar.notify_all();
                        }
                        return Err(err);
                    }
                }
            }

            guard = condvar
                .wait(guard)
                .map_err(|_| "Background PDF pool wait poisoned.".to_string())?;
        }
    }

    fn release_worker(&self, worker: WorkerClient, rendered_doc_id: u32, healthy: bool) {
        let should_keep = if healthy {
            let (lock, condvar) = &*self.pair;
            if let Ok(mut guard) = lock.lock() {
                let doc_matches = guard
                    .active_doc
                    .as_ref()
                    .map(|d| d.doc_id == rendered_doc_id)
                    .unwrap_or(false);
                if !guard.shutdown && doc_matches && guard.total_spawned <= guard.max_workers {
                    guard.idle_workers.push(worker);
                    condvar.notify_all();
                    return;
                }
                guard.total_spawned = guard.total_spawned.saturating_sub(1);
                condvar.notify_all();
                false
            } else {
                false
            }
        } else {
            let (lock, condvar) = &*self.pair;
            if let Ok(mut guard) = lock.lock() {
                guard.total_spawned = guard.total_spawned.saturating_sub(1);
                condvar.notify_all();
            }
            false
        };

        if !should_keep {
            worker.shutdown_and_wait();
        }
    }

    pub fn shutdown(&self) {
        let (workers_to_close, previous_doc) = {
            let (lock, condvar) = &*self.pair;
            let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
            guard.shutdown = true;
            guard.max_closed_doc_id = u32::MAX;
            let previous_doc = guard.active_doc.take();
            guard.total_spawned = guard.total_spawned.saturating_sub(guard.idle_workers.len());
            let drained = std::mem::take(&mut guard.idle_workers);
            condvar.notify_all();
            (drained, previous_doc)
        };

        for worker in workers_to_close {
            worker.shutdown_and_wait();
        }
        // Release the temp-file guard only after idle workers have exited so Windows deletes succeed.
        drop(previous_doc);
    }
}

impl Drop for BgWorkerPool {
    fn drop(&mut self) {
        self.shutdown();

        if let Some(handle) = self.reaper_handle.take() {
            let _ = handle.join();
        }
    }
}

fn idle_reaper_loop(pair: Arc<(Mutex<PoolInner>, Condvar)>) {
    let (lock, condvar) = &*pair;

    loop {
        let expired: Vec<WorkerClient> = {
            let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
            if guard.shutdown {
                break;
            }
            if guard.idle_workers.is_empty() {
                let Ok(next) = condvar.wait(guard) else {
                    break;
                };
                guard = next;
                if guard.shutdown {
                    break;
                }
            } else {
                let Ok((next, _)) = condvar.wait_timeout(guard, WORKER_REAP_INTERVAL) else {
                    break;
                };
                guard = next;
                if guard.shutdown {
                    break;
                }
            }

            let mut to_close = Vec::new();
            let mut i = 0;
            while i < guard.idle_workers.len() {
                if guard.idle_workers[i].last_used.elapsed() >= WORKER_IDLE_TIMEOUT {
                    let worker = guard.idle_workers.swap_remove(i);
                    guard.total_spawned = guard.total_spawned.saturating_sub(1);
                    to_close.push(worker);
                } else {
                    i += 1;
                }
            }
            if !to_close.is_empty() {
                condvar.notify_all();
            }
            to_close
        };

        for worker in expired {
            worker.shutdown_and_wait();
        }
    }
}

fn detect_worker_exe() -> Option<PathBuf> {
    if cfg!(test) {
        return None;
    }
    let exe = std::env::current_exe().ok()?;
    let stem = exe.file_stem()?.to_str()?;
    // Only spawn the actual Setsuha executable (never test runners).
    if stem.eq_ignore_ascii_case("setsuha") {
        Some(exe)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    #[ignore = "opens large PDF in test-files/; run with cargo test -- --ignored"]
    fn worker_protocol_handles_open_render_fit_and_shutdown() {
        let _pdfium_guard = crate::pdf::tests::TEST_PDFIUM_LOCK
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        let Some(sample_pdf) = crate::book_io::find_sample_test_file("SETSUHA_TEST_PDF", "pdf", 10 * 1024 * 1024) else {
            return;
        };

        let pdfium = bind_pdfium().expect("pdfium.dll must load in test");
        let path_bytes = sample_pdf.to_string_lossy().as_bytes().to_vec();

        let mut req_stream = Vec::new();
        // Open doc 1
        req_stream.push(OP_OPEN);
        req_stream.extend_from_slice(&1u32.to_le_bytes());
        req_stream.extend_from_slice(&(path_bytes.len() as u32).to_le_bytes());
        req_stream.extend_from_slice(&path_bytes);
        // Render page 6 (index 5) Fit 1020x570 @ dpr=1.0
        req_stream.push(OP_RENDER_FIT);
        req_stream.extend_from_slice(&1u32.to_le_bytes());
        req_stream.extend_from_slice(&5u32.to_le_bytes());
        req_stream.extend_from_slice(&1020.0f32.to_le_bytes());
        req_stream.extend_from_slice(&570.0f32.to_le_bytes());
        req_stream.extend_from_slice(&1.0f32.to_le_bytes());
        // Render page 6 (index 5) Zoom 2.5x @ dpr=1.5
        req_stream.push(OP_RENDER_ZOOM);
        req_stream.extend_from_slice(&1u32.to_le_bytes());
        req_stream.extend_from_slice(&5u32.to_le_bytes());
        req_stream.extend_from_slice(&2.5f32.to_le_bytes());
        req_stream.extend_from_slice(&1.5f32.to_le_bytes());
        // Shutdown
        req_stream.push(OP_SHUTDOWN);

        let mut reader = Cursor::new(req_stream);
        let mut out_bytes = Vec::new();
        let started = std::time::Instant::now();
        let serve_res = serve_worker_io(&pdfium, &mut reader, &mut out_bytes);
        let elapsed = started.elapsed();
        drop(pdfium);
        serve_res.expect("serve worker io");

        let mut out_cursor = Cursor::new(out_bytes);
        let (st1, _, pay1) = read_worker_reply(&mut out_cursor).expect("open reply");
        assert_eq!(st1, REPLY_OK);
        assert!(pay1.is_empty());

        let (st2, is_slow, pay2) = read_worker_reply(&mut out_cursor).expect("render reply");
        assert_eq!(st2, REPLY_OK);
        assert!(pay2.len() > crate::pdf::HEADER_SIZE_BYTES);
        let w = u32::from_le_bytes(pay2[0..4].try_into().unwrap());
        let h = u32::from_le_bytes(pay2[4..8].try_into().unwrap());
        assert_eq!(
            pay2.len(),
            crate::pdf::HEADER_SIZE_BYTES + (w as usize) * (h as usize) * 4
        );
        let _ = is_slow;

        let (st3, _, pay3) = read_worker_reply(&mut out_cursor).expect("zoom render reply");
        assert_eq!(st3, REPLY_OK);
        assert!(pay3.len() > crate::pdf::HEADER_SIZE_BYTES);
        let zw = u32::from_le_bytes(pay3[0..4].try_into().unwrap());
        let zh = u32::from_le_bytes(pay3[4..8].try_into().unwrap());
        let z_scale = f32::from_le_bytes(pay3[24..28].try_into().unwrap());
        assert_eq!(
            pay3.len(),
            crate::pdf::HEADER_SIZE_BYTES + (zw as usize) * (zh as usize) * 4
        );
        assert!(zw > w && zh > h);
        assert!((z_scale - 2.5).abs() < 0.01);

        let limit_ms = if cfg!(debug_assertions) { 6_000 } else { 2_000 };
        assert!(
            elapsed < std::time::Duration::from_millis(limit_ms),
            "expected worker open+fit+zoom under {limit_ms} ms, took {elapsed:?}"
        );
    }

    #[test]
    fn worker_protocol_rejects_zoom_render_when_doc_not_open() {
        let _pdfium_guard = crate::pdf::tests::TEST_PDFIUM_LOCK
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        let pdfium = bind_pdfium().expect("pdfium.dll must load in test");

        let mut req_stream = Vec::new();
        req_stream.push(OP_RENDER_ZOOM);
        req_stream.extend_from_slice(&42u32.to_le_bytes());
        req_stream.extend_from_slice(&0u32.to_le_bytes());
        req_stream.extend_from_slice(&2.5f32.to_le_bytes());
        req_stream.extend_from_slice(&1.5f32.to_le_bytes());
        req_stream.push(OP_SHUTDOWN);

        let mut reader = Cursor::new(req_stream);
        let mut out_bytes = Vec::new();
        let serve_res = serve_worker_io(&pdfium, &mut reader, &mut out_bytes);
        drop(pdfium);
        serve_res.expect("serve worker io");

        let mut out_cursor = Cursor::new(out_bytes);
        let (status, _, payload) = read_worker_reply(&mut out_cursor).expect("zoom error reply");
        assert_eq!(status, REPLY_ERR);
        assert_eq!(
            String::from_utf8_lossy(&payload),
            "Worker does not have that PDF open."
        );
    }

    #[test]
    fn stale_set_active_doc_after_clear_is_ignored() {
        let pool = BgWorkerPool::new();

        pool.clear_active_doc(5);
        pool.set_active_doc(5, PathBuf::from("closed-5.pdf"), None);
        pool.set_active_doc(4, PathBuf::from("closed-4.pdf"), None);
        {
            let guard = pool.pair.0.lock().unwrap();
            assert!(guard.active_doc.is_none());
            assert_eq!(guard.max_closed_doc_id, 5);
        }

        // Newer doc_id > max_closed_doc_id installs normally, and an older clear does not touch it.
        pool.set_active_doc(6, PathBuf::from("active-6.pdf"), None);
        pool.clear_active_doc(3);
        {
            let guard = pool.pair.0.lock().unwrap();
            let active = guard
                .active_doc
                .as_ref()
                .expect("doc 6 must remain active");
            assert_eq!(active.doc_id, 6);
            assert_eq!(active.path, PathBuf::from("active-6.pdf"));
            assert_eq!(guard.max_closed_doc_id, 5);
            assert!(guard.should_accept_spawned_worker(6));
            assert!(!guard.should_accept_spawned_worker(5));
        }

        // Switching/closing doc or shutting down the pool rejects any in-flight spawned worker.
        pool.clear_active_doc(6);
        {
            let guard = pool.pair.0.lock().unwrap();
            assert!(!guard.should_accept_spawned_worker(6));
        }

        pool.set_active_doc(7, PathBuf::from("active-7.pdf"), None);
        assert!(pool.pair.0.lock().unwrap().should_accept_spawned_worker(7));
        pool.shutdown();
        {
            let guard = pool.pair.0.lock().unwrap();
            assert!(guard.shutdown);
            assert!(guard.active_doc.is_none());
            assert!(!guard.should_accept_spawned_worker(7));
        }
    }

    #[test]
    fn closing_or_shutting_down_pool_releases_temp_pdf_guard() {
        let dir = std::env::temp_dir().join(format!("setsuha-test-pool-guard-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("create temp test dir");
        let path_a = dir.join("a.pdf");
        let path_b = dir.join("b.pdf");
        let path_c = dir.join("c.pdf");
        std::fs::write(&path_a, b"pdf-a").expect("write a.pdf");
        std::fs::write(&path_b, b"pdf-b").expect("write b.pdf");
        std::fs::write(&path_c, b"pdf-c").expect("write c.pdf");

        let pool = BgWorkerPool::new();

        let guard_a = Arc::new(TempFileGuard::new(path_a.clone()));
        pool.set_active_doc(1, path_a.clone(), Some(Arc::clone(&guard_a)));
        drop(guard_a);
        assert!(path_a.exists());

        let guard_b = Arc::new(TempFileGuard::new(path_b.clone()));
        pool.set_active_doc(2, path_b.clone(), Some(Arc::clone(&guard_b)));
        drop(guard_b);
        assert!(!path_a.exists());
        assert!(path_b.exists());

        pool.clear_active_doc(2);
        assert!(!path_b.exists());

        let guard_c = Arc::new(TempFileGuard::new(path_c.clone()));
        pool.set_active_doc(3, path_c.clone(), Some(Arc::clone(&guard_c)));
        drop(guard_c);
        assert!(path_c.exists());

        pool.shutdown();
        assert!(!path_c.exists());

        let _ = std::fs::remove_dir(&dir);
    }
}
