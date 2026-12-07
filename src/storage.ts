// Shared versioned JSON persistence helper used by reading progress (Step 7)
// and app settings (Step 8). Delegates atomic disk I/O to Rust and safely falls
// back to defaults whenever a file is missing, corrupted, or version-mismatched.

import { invoke } from "@tauri-apps/api/core";

export type AllowedStoreName = "progress" | "settings";

export type StorageLoadStatus =
  | "loaded"
  | "migrated"
  | "missing"
  | "corrupted"
  | "io_error"
  | "version_mismatch";

export interface RawStorageReadResult {
  status: "loaded" | "missing" | "corrupted" | "io_error";
  schemaVersion?: number | null;
  data?: unknown;
}

export interface StorageBackend {
  read: (store: AllowedStoreName) => Promise<RawStorageReadResult>;
  write: (store: AllowedStoreName, schemaVersion: number, data: unknown) => Promise<void>;
}

export interface VersionedJsonStoreOptions<T> {
  storeName: AllowedStoreName;
  schemaVersion: number;
  defaultValue: () => T;
  validate: (raw: unknown) => T | null;
  migrate?: (oldVersion: number, raw: unknown) => T | null;
  backend?: StorageBackend;
}

export interface VersionedJsonLoadResult<T> {
  data: T;
  status: StorageLoadStatus;
  foundVersion?: number;
}

export interface VersionedJsonStore<T> {
  load: () => Promise<VersionedJsonLoadResult<T>>;
  save: (data: T) => Promise<boolean>;
}

export const tauriStorageBackend: StorageBackend = {
  read: (store) => invoke<RawStorageReadResult>("storage_read_json", { store }),
  write: (store, schemaVersion, data) =>
    invoke<void>("storage_write_json", { store, schemaVersion, data }),
};

/** Creates a typed, versioned JSON store with sequential atomic saves and safe corruption fallback. */
export function createVersionedJsonStore<T>(
  options: VersionedJsonStoreOptions<T>
): VersionedJsonStore<T> {
  const {
    storeName,
    schemaVersion,
    defaultValue,
    validate,
    migrate,
    backend = tauriStorageBackend,
  } = options;

  let writeChain: Promise<void> = Promise.resolve();

  async function load(): Promise<VersionedJsonLoadResult<T>> {
    let rawResult: RawStorageReadResult;
    try {
      rawResult = await backend.read(storeName);
    } catch {
      return { data: defaultValue(), status: "io_error" };
    }

    if (rawResult.status === "missing") {
      return { data: defaultValue(), status: "missing" };
    }

    if (rawResult.status === "io_error") {
      return { data: defaultValue(), status: "io_error" };
    }

    if (
      rawResult.status === "corrupted" ||
      typeof rawResult.schemaVersion !== "number" ||
      !Number.isInteger(rawResult.schemaVersion) ||
      rawResult.schemaVersion < 1
    ) {
      return { data: defaultValue(), status: "corrupted" };
    }

    const foundVersion = rawResult.schemaVersion;
    if (foundVersion === schemaVersion) {
      const validated = validate(rawResult.data);
      if (validated !== null) {
        return { data: validated, status: "loaded", foundVersion };
      }
      return { data: defaultValue(), status: "corrupted", foundVersion };
    }

    if (migrate) {
      try {
        const migrated = migrate(foundVersion, rawResult.data);
        if (migrated !== null) {
          const validated = validate(migrated);
          if (validated !== null) {
            return { data: validated, status: "migrated", foundVersion };
          }
        }
      } catch {
        return { data: defaultValue(), status: "corrupted", foundVersion };
      }
    }

    return { data: defaultValue(), status: "version_mismatch", foundVersion };
  }

  async function save(data: T): Promise<boolean> {
    const nextWrite = writeChain.then(async () => {
      await backend.write(storeName, schemaVersion, data);
    });
    // Swallow rejection on the chain link itself so later saves continue normally.
    writeChain = nextWrite.catch(() => undefined);

    try {
      await nextWrite;
      return true;
    } catch (err) {
      console.warn(`Could not save "${storeName}" store:`, err);
      return false;
    }
  }

  return { load, save };
}
