// Runs Setsuha's fast code checks: TypeScript types, Rust compile check, and Clippy lints.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...process.env };

// Antigravity's Windows sandbox omits %USERPROFILE%\.cargo\bin from PATH; add it if installed there.
const cargoBinDir = path.join(os.homedir(), ".cargo", "bin");
const cargoBinary = path.join(cargoBinDir, process.platform === "win32" ? "cargo.exe" : "cargo");
if (fs.existsSync(cargoBinary)) {
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  const currentPath = env[pathKey] ?? "";
  if (!currentPath.toLowerCase().includes(cargoBinDir.toLowerCase())) {
    env[pathKey] = currentPath ? `${cargoBinDir}${path.delimiter}${currentPath}` : cargoBinDir;
  }
}

const tscEntry = path.join(rootDir, "node_modules", "typescript", "bin", "tsc");
const steps = [
  {
    label: "TypeScript check (tsc --noEmit)",
    command: process.execPath,
    args: [tscEntry, "--noEmit"],
  },
  {
    label: "Rust compile check (cargo check)",
    command: "cargo",
    args: ["check", "--manifest-path", "src-tauri/Cargo.toml", "--all-targets"],
  },
  {
    label: "Rust lint check (cargo clippy)",
    command: "cargo",
    args: ["clippy", "--manifest-path", "src-tauri/Cargo.toml", "--all-targets", "--", "-D", "warnings"],
  },
];

for (const step of steps) {
  console.log(`\n==> ${step.label}`);
  const result = spawnSync(step.command, step.args, {
    cwd: rootDir,
    env,
    stdio: "inherit",
  });
  if (result.error) {
    console.error(`Failed to start "${step.command}": ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

console.log("\nAll fast checks passed.");
