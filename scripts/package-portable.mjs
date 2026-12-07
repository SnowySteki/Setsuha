// Packages the Windows release build into a true-portable ZIP archive next to the NSIS installer.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
const version = pkg.version;

const releaseDir = path.join(rootDir, "src-tauri", "target", "release");
const exePath = path.join(releaseDir, "setsuha.exe");
const pdfiumPath = path.join(rootDir, "src-tauri", "pdfium.dll");
const licensePath = path.join(rootDir, "LICENSE");

for (const requiredPath of [exePath, pdfiumPath, licensePath]) {
  if (!fs.existsSync(requiredPath)) {
    console.error(`Missing required file for portable package: ${requiredPath}`);
    process.exit(1);
  }
}

const portableOutDir = path.join(releaseDir, "bundle", "portable");
const stageDir = path.join(portableOutDir, "stage");
const zipPath = path.join(portableOutDir, `Setsuha_${version}_x64-portable.zip`);

fs.rmSync(stageDir, { recursive: true, force: true });
fs.mkdirSync(stageDir, { recursive: true });
fs.rmSync(zipPath, { force: true });

fs.copyFileSync(exePath, path.join(stageDir, "setsuha.exe"));
fs.copyFileSync(pdfiumPath, path.join(stageDir, "pdfium.dll"));
fs.copyFileSync(licensePath, path.join(stageDir, "LICENSE"));
fs.writeFileSync(
  path.join(stageDir, "portable.txt"),
  [
    "Setsuha Portable Mode Marker",
    "",
    "While this file sits next to setsuha.exe, Setsuha stores all settings,",
    "reading progress, disk caches, and WebView2 browser data inside the local",
    "`data` folder next to setsuha.exe instead of writing to Windows AppData.",
    "",
    "Delete this file if you prefer standard Windows AppData storage.",
    "",
  ].join("\r\n"),
  "utf8"
);

if (process.platform !== "win32") {
  console.error("package-portable.mjs must run on Windows to archive Windows binaries.");
  process.exit(1);
}

const compressCmd = `$ProgressPreference = 'SilentlyContinue'; Compress-Archive -Path '${stageDir}\\*' -DestinationPath '${zipPath}' -Force`;
const zipResult = spawnSync("powershell.exe", ["-NoProfile", "-Command", compressCmd], {
  cwd: rootDir,
  stdio: "inherit",
});
if (zipResult.error) {
  console.error(`Failed to run Compress-Archive: ${zipResult.error.message}`);
  process.exit(1);
}
if (zipResult.status !== 0) {
  process.exit(zipResult.status ?? 1);
}

const zipBytes = fs.readFileSync(zipPath);
const sha256 = crypto.createHash("sha256").update(zipBytes).digest("hex").toUpperCase();

console.log(`Portable archive: ${zipPath}`);
console.log(`Size: ${zipBytes.length} bytes`);
console.log(`SHA-256: ${sha256}`);
