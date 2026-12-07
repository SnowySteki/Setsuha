// Pure page-number parsing/clamping and shared inline page-jump input controller
// for the bottom-bar page indicator across PDF, CBZ, and EPUB.

export type ParsedJumpPage =
  | {
      valid: true;
      pageNumber: number;
      pageIndex: number;
    }
  | {
      valid: false;
    };

export interface PageJumpContext {
  currentPage: number;
  totalPages: number;
}

export interface AttachPageJumpOptions {
  triggerBtn: HTMLButtonElement | null;
  inputEl: HTMLInputElement | null;
  viewportEl: HTMLElement | null;
  getContext: () => PageJumpContext | null;
  onJump: (pageIndex: number) => void;
}

export interface PageJumpController {
  open: () => void;
  cancel: (restoreFocus?: boolean) => void;
  isEditing: () => boolean;
}

/** Parses a 1-based page number string and clamps it into `[1, floor(totalPages)]`. */
export function parseJumpPageInput(raw: string, totalPages: number): ParsedJumpPage {
  if (!Number.isFinite(totalPages) || totalPages < 1) {
    return { valid: false };
  }
  const trimmed = raw.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) {
    return { valid: false };
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed)) {
    return { valid: false };
  }
  const maxPage = Math.max(1, Math.floor(totalPages));
  const pageNumber = Math.max(1, Math.min(maxPage, parsed));
  return {
    valid: true,
    pageNumber,
    pageIndex: pageNumber - 1,
  };
}

/** Wires a clickable bottom-bar page indicator that swaps cleanly to an inline number input. */
export function attachPageJumpInput(options: AttachPageJumpOptions): PageJumpController {
  const { triggerBtn, inputEl, viewportEl, getContext, onJump } = options;
  let editing = false;

  const exitEditing = (restoreFocus: boolean): void => {
    if (!editing) return;
    editing = false;
    if (inputEl) {
      inputEl.hidden = true;
      inputEl.value = "";
    }
    if (triggerBtn) {
      triggerBtn.hidden = false;
    }
    if (restoreFocus) {
      viewportEl?.focus({ preventScroll: true });
    }
  };

  const open = (): void => {
    if (!triggerBtn || !inputEl) return;
    const ctx = getContext();
    if (!ctx || !Number.isFinite(ctx.totalPages) || ctx.totalPages < 1) {
      return;
    }
    if (editing) {
      inputEl.focus({ preventScroll: true });
      inputEl.select();
      return;
    }

    const total = Math.max(1, Math.floor(ctx.totalPages));
    const current = Math.max(1, Math.min(total, Math.floor(ctx.currentPage || 1)));
    editing = true;
    triggerBtn.hidden = true;
    inputEl.hidden = false;
    inputEl.value = String(current);
    inputEl.focus({ preventScroll: true });
    inputEl.select();
  };

  const cancel = (restoreFocus = false): void => {
    exitEditing(restoreFocus);
  };

  triggerBtn?.addEventListener("click", () => {
    open();
  });

  inputEl?.addEventListener("keydown", (event) => {
    // Never allow reader shortcuts (D, G, T, arrows, Space) to trigger while typing.
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      const ctx = getContext();
      const parsed = ctx ? parseJumpPageInput(inputEl.value, ctx.totalPages) : { valid: false as const };
      exitEditing(true);
      if (parsed.valid) {
        onJump(parsed.pageIndex);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      exitEditing(true);
    }
  });

  inputEl?.addEventListener("keyup", (event) => {
    event.stopPropagation();
  });

  inputEl?.addEventListener("blur", () => {
    if (document.body?.classList.contains("is-context-menu-open")) {
      return;
    }
    exitEditing(false);
  });

  return {
    open,
    cancel,
    isEditing: () => editing,
  };
}
