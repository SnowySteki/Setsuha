// Custom rounded tooltip manager that replaces WebView2's square OS tooltips
// across `[title]` controls while keeping native HTML accessibility/titles intact.

export const TOOLTIP_VIEWPORT_MARGIN_PX = 8;
export const TOOLTIP_GAP_PX = 6;
export const TOOLTIP_SHOW_DELAY_MS = 420;
export const TOOLTIP_WARM_WINDOW_MS = 300;

export interface TooltipPositionParams {
  anchorLeft: number;
  anchorTop: number;
  anchorRight: number;
  anchorBottom: number;
  tipWidth: number;
  tipHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  marginPx?: number;
  gapPx?: number;
}

export interface TooltipPositionResult {
  left: number;
  top: number;
  placement: "top" | "bottom";
}

function clampCoord(value: number, min: number, max: number): number {
  if (max <= min) return min;
  return Math.max(min, Math.min(max, value));
}

/** Computes a clamped rounded-tooltip coordinate box without overflowing viewport edges. */
export function computeTooltipPosition(params: TooltipPositionParams): TooltipPositionResult {
  const margin = params.marginPx ?? TOOLTIP_VIEWPORT_MARGIN_PX;
  const gap = params.gapPx ?? TOOLTIP_GAP_PX;
  const tipW = Math.max(0, params.tipWidth);
  const tipH = Math.max(0, params.tipHeight);
  const vpW = Math.max(margin * 2 + 1, params.viewportWidth);
  const vpH = Math.max(margin * 2 + 1, params.viewportHeight);

  const anchorCenterX = (params.anchorLeft + params.anchorRight) * 0.5;
  const anchorCenterY = (params.anchorTop + params.anchorBottom) * 0.5;
  const maxLeft = Math.max(margin, vpW - margin - tipW);
  const left = Math.round(clampCoord(anchorCenterX - tipW * 0.5, margin, maxLeft));

  const topCandidate = params.anchorTop - gap - tipH;
  const bottomCandidate = params.anchorBottom + gap;
  const fitsAbove = topCandidate >= margin;
  const fitsBelow = bottomCandidate + tipH <= vpH - margin;

  // Prefer above for controls in the bottom half (e.g. reader footer) and below near the top bar.
  const preferAbove = anchorCenterY >= vpH * 0.5;
  let placement: "top" | "bottom";
  let rawTop: number;
  if (preferAbove) {
    if (fitsAbove || !fitsBelow) {
      placement = "top";
      rawTop = topCandidate;
    } else {
      placement = "bottom";
      rawTop = bottomCandidate;
    }
  } else if (fitsBelow || !fitsAbove) {
    placement = "bottom";
    rawTop = bottomCandidate;
  } else {
    placement = "top";
    rawTop = topCandidate;
  }

  const maxTop = Math.max(margin, vpH - margin - tipH);
  const top = Math.round(clampCoord(rawTop, margin, maxTop));
  return { left, top, placement };
}

let initialized = false;

/** Initializes rounded hover/focus tooltips for every element carrying a `title` attribute. */
export function initTooltips(): void {
  if (initialized || typeof document === "undefined") return;
  initialized = true;

  const tipEl = document.createElement("div");
  tipEl.id = "app-tooltip";
  tipEl.className = "app-tooltip";
  tipEl.setAttribute("role", "tooltip");
  tipEl.setAttribute("aria-hidden", "true");
  tipEl.hidden = true;
  document.body.appendChild(tipEl);

  let activeHost: HTMLElement | null = null;
  let stashedTitle = "";
  let showTimer: number | null = null;
  let lastHiddenAt = 0;
  let hostObserver: MutationObserver | null = null;

  const clearShowTimer = (): void => {
    if (showTimer !== null) {
      window.clearTimeout(showTimer);
      showTimer = null;
    }
  };

  const disconnectObserver = (): void => {
    hostObserver?.disconnect();
    hostObserver = null;
  };

  const restoreHostTitle = (): void => {
    disconnectObserver();
    if (activeHost && stashedTitle) {
      // Only restore if app code didn't already overwrite `title` while the host was active.
      if (!activeHost.hasAttribute("title")) {
        activeHost.setAttribute("title", stashedTitle);
      }
    }
    activeHost = null;
    stashedTitle = "";
  };

  const positionTooltip = (host: HTMLElement): void => {
    if (tipEl.hidden) return;
    const anchor = host.getBoundingClientRect();
    const tipRect = tipEl.getBoundingClientRect();
    const pos = computeTooltipPosition({
      anchorLeft: anchor.left,
      anchorTop: anchor.top,
      anchorRight: anchor.right,
      anchorBottom: anchor.bottom,
      tipWidth: tipRect.width,
      tipHeight: tipRect.height,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    });
    tipEl.style.left = `${pos.left}px`;
    tipEl.style.top = `${pos.top}px`;
    tipEl.dataset.placement = pos.placement;
  };

  const showTooltipForActiveHost = (): void => {
    if (!activeHost || !activeHost.isConnected) {
      hideTooltip();
      return;
    }
    const text = stashedTitle.trim();
    if (!text) {
      hideTooltip();
      return;
    }
    tipEl.textContent = text;
    tipEl.hidden = false;
    tipEl.setAttribute("aria-hidden", "false");
    positionTooltip(activeHost);
    tipEl.classList.add("is-open");
  };

  const hideTooltip = (markWarm = true): void => {
    clearShowTimer();
    const wasVisible = !tipEl.hidden;
    tipEl.classList.remove("is-open");
    tipEl.setAttribute("aria-hidden", "true");
    tipEl.hidden = true;
    restoreHostTitle();
    if (markWarm && wasVisible) {
      lastHiddenAt = performance.now();
    }
  };

  const findTooltipHost = (start: EventTarget | null): HTMLElement | null => {
    let el = start instanceof Element ? start : null;
    while (el) {
      if (el instanceof HTMLElement && el.hasAttribute("title")) {
        return el;
      }
      el = el.parentElement;
    }
    return null;
  };

  const activateHost = (host: HTMLElement, immediate = false): void => {
    if (activeHost === host) {
      if (!tipEl.hidden) {
        positionTooltip(host);
      }
      return;
    }

    const hadVisibleTip = !tipEl.hidden;
    hideTooltip(hadVisibleTip);

    const rawTitle = host.getAttribute("title") ?? "";
    if (!rawTitle.trim()) return;

    activeHost = host;
    stashedTitle = rawTitle;
    // Remove native `title` while hovered/focused so Windows/WebView2 never paints a square OS tooltip.
    host.removeAttribute("title");

    // Keep tooltip text synchronized if dynamic status/toggle titles update under the cursor.
    hostObserver = new MutationObserver(() => {
      if (activeHost !== host) return;
      if (host.hasAttribute("title")) {
        const nextTitle = host.getAttribute("title") ?? "";
        host.removeAttribute("title");
        stashedTitle = nextTitle;
        if (!tipEl.hidden) {
          if (nextTitle.trim()) {
            tipEl.textContent = nextTitle.trim();
            positionTooltip(host);
          } else {
            hideTooltip(false);
          }
        }
      }
    });
    hostObserver.observe(host, { attributes: true, attributeFilter: ["title"] });

    const isWarm = hadVisibleTip || performance.now() - lastHiddenAt <= TOOLTIP_WARM_WINDOW_MS;
    const delayMs = immediate || isWarm ? 40 : TOOLTIP_SHOW_DELAY_MS;
    showTimer = window.setTimeout(() => {
      showTimer = null;
      showTooltipForActiveHost();
    }, delayMs);
  };

  document.addEventListener("pointerover", (event) => {
    if (event.pointerType === "touch") return;
    if ((event.buttons & 1) !== 0 || (event.buttons & 2) !== 0) return;
    const host = findTooltipHost(event.target);
    if (!host) {
      if (activeHost) {
        hideTooltip();
      }
      return;
    }
    activateHost(host, false);
  });

  document.addEventListener("pointerout", (event) => {
    if (!activeHost) return;
    const related = event.relatedTarget as Node | null;
    if (related && activeHost.contains(related)) return;
    const nextHost = findTooltipHost(related);
    if (nextHost && nextHost !== activeHost) {
      activateHost(nextHost, false);
      return;
    }
    hideTooltip();
  });

  document.addEventListener("focusin", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    let isFocusVisible = false;
    try {
      isFocusVisible = target.matches(":focus-visible");
    } catch {
      isFocusVisible = false;
    }
    if (!isFocusVisible) return;
    const host = findTooltipHost(target);
    if (host) {
      activateHost(host, false);
    }
  });

  document.addEventListener("focusout", (event) => {
    if (!activeHost) return;
    const related = event.relatedTarget as Node | null;
    if (related && activeHost.contains(related)) return;
    hideTooltip(false);
  });

  document.addEventListener("pointerdown", () => hideTooltip(false), { capture: true });
  document.addEventListener("wheel", () => hideTooltip(false), { capture: true, passive: true });
  document.addEventListener("scroll", () => hideTooltip(false), { capture: true, passive: true });
  document.addEventListener("keydown", () => hideTooltip(false), { capture: true });
  document.addEventListener("contextmenu", () => hideTooltip(false), { capture: true });
  window.addEventListener("blur", () => hideTooltip(false));
  window.addEventListener("resize", () => hideTooltip(false));
}
