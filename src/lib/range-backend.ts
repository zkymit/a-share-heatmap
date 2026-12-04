import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";

/**
 * Server-side helper for the local DuckDb-Stock range backend (backend/range_server.py).
 *
 * The date-range filter needs that Python process on 127.0.0.1:7901. Relying on the
 * dev launcher alone is fragile: VSCode can start Next through several configs, and a
 * stopped debug session takes the child process with it. So the API route heals
 * itself here: probe /health, and if nothing answers, spawn the backend once and wait
 * for it to become ready.
 *
 * Disabled in production: Vercel has neither Python nor DuckDb-Stock, and the route should
 * keep returning the current 503 instead of trying to fork a process.
 */

const DEFAULT_RANGE_URL = "http://127.0.0.1:7901";
const HEALTH_TIMEOUT_MS = 800;
const START_WAIT_MS = 9_000;
const LOG_MAX_LINES = 40;

type BackendState = {
  child: ChildProcess | null;
  starting: Promise<RangeBackendStatus> | null;
  logLines: string[];
};

export type RangeBackendStatus = {
  ok: boolean;
  /** Short machine-readable reason, e.g. "missing-venv" / "port-unreachable". */
  reason?: string;
  /** Human readable hint, shown next to the UI error. */
  detail?: string;
};

const globalKey = "__aShareHeatmapRangeBackend__";

function state(): BackendState {
  const holder = globalThis as typeof globalThis & { [globalKey]?: BackendState };
  holder[globalKey] ??= { child: null, starting: null, logLines: [] };
  return holder[globalKey]!;
}

function rangeUrl() {
  return process.env.STOCKDB_RANGE_URL ?? DEFAULT_RANGE_URL;
}

function repoRoot() {
  return process.cwd();
}

function pythonBin() {
  const windows = path.join(repoRoot(), ".venv", "Scripts", "python.exe");
  const posix = path.join(repoRoot(), ".venv", "bin", "python");
  if (existsSync(windows)) {
    return windows;
  }
  if (existsSync(posix)) {
    return posix;
  }
  return null;
}

async function probeHealth(): Promise<boolean> {
  try {
    const response = await fetch(`${rangeUrl()}/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function noteLogLine(line: string) {
  const trimmed = line.trim();
  if (!trimmed) {
    return;
  }
  const current = state();
  current.logLines.push(trimmed);
  if (current.logLines.length > LOG_MAX_LINES) {
    current.logLines.splice(0, current.logLines.length - LOG_MAX_LINES);
  }
  try {
    const logDir = path.join(repoRoot(), ".tmp");
    mkdirSync(logDir, { recursive: true });
    appendFileSync(path.join(logDir, "range-backend.log"), `${trimmed}\n`);
  } catch {
    /* Logging must never break the request. */
  }
}

function lastLogLine() {
  const lines = state().logLines;
  return lines.length > 0 ? lines[lines.length - 1] : "";
}

async function waitUntilReady(): Promise<RangeBackendStatus> {
  const deadline = Date.now() + START_WAIT_MS;
  while (Date.now() < deadline) {
    if (await probeHealth()) {
      return { ok: true };
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const tail = lastLogLine();
  return {
    ok: false,
    reason: "start-timeout",
    detail: tail || "后端在 9 秒内没有就绪",
  };
}

function spawnBackend(): RangeBackendStatus {
  const python = pythonBin();
  const script = path.join(repoRoot(), "backend", "range_server.py");

  if (!python) {
    return { ok: false, reason: "missing-venv", detail: ".venv 不存在" };
  }
  if (!existsSync(script)) {
    return { ok: false, reason: "missing-script", detail: "backend/range_server.py 不存在" };
  }

  const child = spawn(python, [script], {
    cwd: repoRoot(),
    env: { ...process.env, PYTHONUNBUFFERED: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  state().child = child;

  child.stdout?.on("data", (chunk: Buffer) => noteLogLine(String(chunk)));
  child.stderr?.on("data", (chunk: Buffer) => noteLogLine(String(chunk)));
  child.on("error", (error) => {
    noteLogLine(`spawn failed: ${error.message}`);
  });
  child.on("exit", (code) => {
    const current = state();
    if (current.child === child) {
      current.child = null;
    }
    noteLogLine(`backend exited (code ${code ?? "null"})`);
  });

  return { ok: true };
}

/** Idempotent: concurrent callers share one start attempt. */
export async function ensureRangeBackend(): Promise<RangeBackendStatus> {
  if (process.env.STOCKDB_RANGE_AUTOSTART === "0" || process.env.NODE_ENV === "production") {
    return { ok: false, reason: "autostart-disabled", detail: "当前环境不自动启动 Python 后端" };
  }

  if (await probeHealth()) {
    return { ok: true };
  }

  const current = state();
  if (current.starting) {
    return current.starting;
  }

  current.starting = (async () => {
    const spawned = spawnBackend();
    if (!spawned.ok) {
      return spawned;
    }
    return waitUntilReady();
  })().finally(() => {
    state().starting = null;
  });

  return current.starting;
}

export function getRangeBackendLogTail() {
  return [...state().logLines];
}
