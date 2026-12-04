#!/usr/bin/env node
/**
 * Dev launcher: starts the local DuckDb-Stock range backend alongside `next dev`.
 *
 * Why: the custom date-range filter reads DuckDb-Stock through backend/range_server.py
 * (127.0.0.1:7901). Without it the filter degrades to "Python 后端未启动", which is
 * easy to hit when you just press F5 in VSCode. This wrapper makes `npm run dev`
 * self-sufficient and still works when the backend is already running.
 *
 * Graceful degradation: missing venv / missing SDK / backend crash never blocks
 * `next dev`; the heatmap itself only needs the day/week/month/year path.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");
const pythonBin = path.join(root, ".venv", "Scripts", "python.exe");
const rangeServer = path.join(root, "backend", "range_server.py");
const rangeUrl = process.env.STOCKDB_RANGE_URL ?? "http://127.0.0.1:7901";

function log(message) {
  process.stdout.write(`[dev] ${message}\n`);
}

async function isRangeBackendUp() {
  try {
    const response = await fetch(`${rangeUrl}/health`, { signal: AbortSignal.timeout(800) });
    return response.ok;
  } catch {
    return false;
  }
}

async function startRangeBackend() {
  if (await isRangeBackendUp()) {
    log(`range backend already running at ${rangeUrl}`);
    return null;
  }
  if (!existsSync(pythonBin) || !existsSync(rangeServer)) {
    log("range backend skipped: .venv or backend/range_server.py is missing");
    log("  date-range filter will report a missing Python backend");
    return null;
  }

  const child = spawn(pythonBin, [rangeServer], {
    cwd: root,
    env: { ...process.env, PYTHONUNBUFFERED: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => process.stdout.write(String(chunk)));
  child.stderr.on("data", (chunk) => process.stderr.write(String(chunk)));
  child.on("exit", (code, signal) => {
    if (code !== 0 && code !== null) {
      log(`range backend exited (code ${code}); date-range filter will be unavailable`);
    }
    void signal;
  });
  log(`range backend starting: ${rangeUrl}`);
  return child;
}

async function main() {
  const rangeChild = await startRangeBackend();

  const nextChild = spawn(process.execPath, [nextBin, "dev"], {
    cwd: root,
    env: process.env,
    stdio: "inherit",
  });

  const stop = (signal) => {
    if (rangeChild && !rangeChild.killed) {
      rangeChild.kill();
    }
    if (!nextChild.killed) {
      nextChild.kill(signal);
    }
  };

  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));

  nextChild.on("exit", (code) => {
    if (rangeChild && !rangeChild.killed) {
      rangeChild.kill();
    }
    process.exit(code ?? 0);
  });
}

main().catch((error) => {
  console.error("[dev] failed to start:", error);
  process.exit(1);
});
