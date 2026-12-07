// Custom merged title bar wiring (Setsuha icon + Minimize / Maximize / Close controls).

import { getCurrentWindow } from "@tauri-apps/api/window";
import appIconUrl from "../src-tauri/icons/64x64.png";

/** Wires the merged title bar icon and Windows-style caption buttons. */
export function initTitlebar(): void {
  const iconEl = document.getElementById("titlebar-app-icon");
  if (iconEl instanceof HTMLImageElement) {
    iconEl.src = appIconUrl;
  }

  const minBtn = document.getElementById("win-min-btn") as HTMLButtonElement | null;
  const maxBtn = document.getElementById("win-max-btn") as HTMLButtonElement | null;
  const closeBtn = document.getElementById("win-close-btn") as HTMLButtonElement | null;

  const appWindow = getCurrentWindow();
  let syncSeq = 0;

  async function syncMaximizedState(): Promise<void> {
    if (!maxBtn) return;
    const seq = ++syncSeq;
    try {
      const maximized = await appWindow.isMaximized();
      if (seq !== syncSeq) return;
      maxBtn.classList.toggle("is-maximized", maximized);
      const label = maximized ? "Restore" : "Maximize";
      maxBtn.setAttribute("aria-label", label);
      maxBtn.setAttribute("title", label);
    } catch {
      // Ignore window state query errors if the window is closing.
    }
  }

  minBtn?.addEventListener("click", () => {
    void appWindow.minimize().catch(() => {});
  });

  maxBtn?.addEventListener("click", () => {
    void appWindow
      .toggleMaximize()
      .then(() => syncMaximizedState())
      .catch(() => {});
  });

  closeBtn?.addEventListener("click", () => {
    void appWindow.close().catch(() => {});
  });

  void syncMaximizedState();

  let unlistenResize: (() => void) | null = null;
  let cleanedUp = false;

  void appWindow
    .onResized(() => {
      void syncMaximizedState();
    })
    .then((unlisten) => {
      if (cleanedUp) {
        unlisten();
        return;
      }
      unlistenResize = unlisten;
    })
    .catch(() => {});

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    syncSeq += 1;
    unlistenResize?.();
    unlistenResize = null;
  };

  window.addEventListener("pagehide", cleanup, { once: true });
  window.addEventListener("beforeunload", cleanup, { once: true });
}
