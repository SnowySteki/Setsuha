import { Effect, getCurrentWindow } from "@tauri-apps/api/window";

export type EffectChoice = "mica" | "tabbed" | "acrylic" | "none";

export const DEFAULT_BLUR_EFFECT: EffectChoice = "mica";

const EFFECT_MAP: Record<EffectChoice, Effect | null> = {
  mica: Effect.Mica,
  tabbed: Effect.Tabbed,
  acrylic: Effect.Acrylic,
  none: null,
};

export const EFFECT_LABELS: Record<EffectChoice, string> = {
  mica: "Mica",
  tabbed: "Mica Alt",
  acrylic: "Acrylic",
  none: "None",
};

let blurApplySeq = 0;

/** Returns true when `value` is one of the supported Windows backdrop effects. */
export function isEffectChoice(value: unknown): value is EffectChoice {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(EFFECT_MAP, value);
}

/** Switches the Windows DWM backdrop effect cleanly while the app runs. */
export async function applyBlurEffect(choice: EffectChoice): Promise<void> {
  const seq = ++blurApplySeq;
  // Resolve the Tauri window lazily so Node unit tests can import `settings.ts` safely.
  const appWindow = getCurrentWindow();

  // Always clear first so Acrylic composition state doesn't stick when switching.
  await appWindow.clearEffects();
  if (seq !== blurApplySeq) return;

  const tauriEffect = EFFECT_MAP[choice];
  if (tauriEffect !== null) {
    await appWindow.setEffects({ effects: [tauriEffect] });
    if (seq !== blurApplySeq) return;
  }

  if (typeof document !== "undefined" && document.body) {
    document.body.dataset.effect = choice;
  }
}
