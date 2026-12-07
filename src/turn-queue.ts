// Shared sequential page-turn queue used across PDF, CBZ, fixed-layout EPUB, and reflowable EPUB
// so held keys and rapid wheel notches switch pages one-by-one without skipping or coasting.

export type TurnDirection = 1 | -1;
export type TurnInputKind = "discrete" | "repeat";

export interface TurnStepContext {
  direction: TurnDirection;
  kind: TurnInputKind;
  pendingCount: number;
  isBurst: boolean;
}

export interface TurnQueuePressureEvent {
  direction: TurnDirection;
  kind: TurnInputKind;
  activeDirection: TurnDirection | null;
  pendingCount: number;
  reversed: boolean;
}

export interface SequentialTurnQueueOptions {
  /** Executes one single-page/spread turn and resolves `true` if the position moved. */
  performStep: (direction: TurnDirection, context?: TurnStepContext) => Promise<boolean> | boolean;
  /** Maximum discrete clicks/notches buffered behind the active turn (defaults to 2). */
  maxDiscreteQueue?: number;
  /** Waits until the just-committed page has painted on screen before starting the next step. */
  waitForPaintFrame?: () => Promise<void>;
  /** Called immediately when new input arrives while another turn step is already in flight. */
  onInputQueued?: (event: TurnQueuePressureEvent) => void;
}

export interface SequentialTurnQueue {
  enqueue: (direction: TurnDirection, kind?: TurnInputKind) => void;
  cancelRepeat: (direction?: TurnDirection) => void;
  reset: () => void;
  isBusy: () => boolean;
}

const DEFAULT_MAX_DISCRETE_QUEUE = 2;
const BURST_STEP_GAP_MS = 350;

function defaultWaitForPaintFrame(): Promise<void> {
  if (
    typeof requestAnimationFrame === "function" &&
    !(typeof document !== "undefined" && document.hidden)
  ) {
    return new Promise((resolve) => {
      let settled = false;
      let timerId: ReturnType<typeof setTimeout> | null = null;
      let rafId: number | null = null;

      const finish = () => {
        if (settled) return;
        settled = true;
        if (typeof document !== "undefined") {
          document.removeEventListener("visibilitychange", onVisibilityChange);
        }
        resolve();
      };

      const onVisibilityChange = () => {
        if (typeof document !== "undefined" && document.hidden) {
          if (rafId !== null && typeof cancelAnimationFrame === "function") {
            cancelAnimationFrame(rafId);
            rafId = null;
          }
          if (timerId !== null) {
            clearTimeout(timerId);
            timerId = null;
          }
          finish();
        }
      };

      if (typeof document !== "undefined") {
        document.addEventListener("visibilitychange", onVisibilityChange);
      }

      // Wait for rAF + macrotask so WebView2 finishes committing the painted frame before the next turn.
      rafId = requestAnimationFrame(() => {
        rafId = null;
        timerId = setTimeout(() => {
          timerId = null;
          finish();
        }, 0);
      });
    });
  }

  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/**
 * Coordinates page turns strictly one step at a time.
 * Never cancels an in-flight turn on repeat input, caps discrete click/wheel backlog,
 * and stores at most one pending repeat turn so releasing a held key stops cleanly.
 */
export function createSequentialTurnQueue(
  options: SequentialTurnQueueOptions
): SequentialTurnQueue {
  const performStep = options.performStep;
  const maxDiscreteQueue = Math.max(
    1,
    Math.floor(options.maxDiscreteQueue ?? DEFAULT_MAX_DISCRETE_QUEUE)
  );
  const waitForPaintFrame = options.waitForPaintFrame ?? defaultWaitForPaintFrame;
  const onInputQueued = options.onInputQueued;

  const discreteQueue: TurnDirection[] = [];
  let pendingRepeatDir: TurnDirection | null = null;
  let activeDir: TurnDirection | null = null;
  let lastStepStartedAt = 0;
  let busy = false;
  let generation = 0;

  function dropQueuedDirection(targetDir: TurnDirection): void {
    for (let i = discreteQueue.length - 1; i >= 0; i -= 1) {
      if (discreteQueue[i] === targetDir) {
        discreteQueue.splice(i, 1);
      }
    }
    if (pendingRepeatDir === targetDir) {
      pendingRepeatDir = null;
    }
  }

  function clearOppositePending(direction: TurnDirection): void {
    dropQueuedDirection(direction === 1 ? -1 : 1);
  }

  function getPendingCount(): number {
    return discreteQueue.length + (pendingRepeatDir !== null ? 1 : 0);
  }

  async function pump(): Promise<void> {
    const myGen = generation;
    busy = true;

    try {
      while (myGen === generation) {
        let nextDir: TurnDirection | null = null;
        let nextKind: TurnInputKind = "discrete";
        if (discreteQueue.length > 0) {
          nextDir = discreteQueue.shift() ?? null;
          nextKind = "discrete";
        } else if (pendingRepeatDir !== null) {
          nextDir = pendingRepeatDir;
          nextKind = "repeat";
          pendingRepeatDir = null;
        }

        if (nextDir === null) {
          break;
        }

        const now = typeof performance !== "undefined" ? performance.now() : Date.now();
        const pendingCount = getPendingCount();
        const isBurst =
          nextKind === "repeat" ||
          pendingCount > 0 ||
          (lastStepStartedAt > 0 && now - lastStepStartedAt < BURST_STEP_GAP_MS);
        lastStepStartedAt = now;
        activeDir = nextDir;

        const moved = await performStep(nextDir, {
          direction: nextDir,
          kind: nextKind,
          pendingCount,
          isBurst,
        });
        if (myGen !== generation) {
          return;
        }

        if (!moved) {
          // Stop draining same-direction queued turns once a book boundary is reached.
          dropQueuedDirection(nextDir);
          activeDir = null;
          continue;
        }

        await waitForPaintFrame();
        if (myGen !== generation) {
          return;
        }
        activeDir = null;
      }
    } finally {
      if (myGen === generation) {
        activeDir = null;
        busy = false;
      }
    }
  }

  return {
    enqueue(direction: TurnDirection, kind: TurnInputKind = "discrete"): void {
      const reversed = busy && activeDir !== null && activeDir !== direction;
      clearOppositePending(direction);
      if (kind === "repeat") {
        // Keep only a single pending repeat slot so held keys stop promptly on keyup.
        pendingRepeatDir = direction;
      } else if (discreteQueue.length < maxDiscreteQueue) {
        discreteQueue.push(direction);
      }

      if (busy) {
        onInputQueued?.({
          direction,
          kind,
          activeDirection: activeDir,
          pendingCount: getPendingCount(),
          reversed,
        });
      } else {
        void pump();
      }
    },

    cancelRepeat(direction?: TurnDirection): void {
      if (direction === undefined || pendingRepeatDir === direction) {
        pendingRepeatDir = null;
      }
    },

    reset(): void {
      generation += 1;
      discreteQueue.length = 0;
      pendingRepeatDir = null;
      activeDir = null;
      busy = false;
    },

    isBusy(): boolean {
      return busy;
    },
  };
}
