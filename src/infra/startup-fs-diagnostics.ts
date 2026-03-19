import fs from "node:fs";
import process from "node:process";

const ENABLED =
  process.env.OPENCLAW_STARTUP_FS_TRACE === "1" ||
  process.env.OPENCLAW_STARTUP_DIAGNOSTICS === "1";

const GLOBAL_KEY = Symbol.for("openclaw.startup-fs-diagnostics");

type DiagnosticState = {
  installed: boolean;
  counts: Map<string, number>;
};

const globalState = globalThis as typeof globalThis & {
  [GLOBAL_KEY]?: DiagnosticState;
};

function getState(): DiagnosticState {
  if (!globalState[GLOBAL_KEY]) {
    globalState[GLOBAL_KEY] = {
      installed: false,
      counts: new Map(),
    };
  }
  return globalState[GLOBAL_KEY];
}

function formatPathArg(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value instanceof URL) {
    return value.href;
  }
  if (Buffer.isBuffer(value)) {
    return value.toString("utf8");
  }
  return String(value);
}

function formatError(err: unknown): string {
  if (!err || typeof err !== "object") {
    return String(err);
  }
  const code = "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  const message = "message" in err ? String((err as { message?: unknown }).message ?? "") : "";
  return [code, message].filter(Boolean).join(" ");
}

function traceFailure(op: string, pathArg: unknown, err: unknown): void {
  const state = getState();
  const key = `${op} ${formatPathArg(pathArg)} :: ${formatError(err)}`;
  const count = (state.counts.get(key) ?? 0) + 1;
  state.counts.set(key, count);
  if (count <= 3 || count === 5 || count === 10 || count % 25 === 0) {
    process.stderr.write(`[startup-fs] ${count}x ${key}\n`);
  }
}

function wrapAsyncMethod<K extends keyof typeof fs.promises>(name: K): void {
  const original = fs.promises[name];
  if (typeof original !== "function") {
    return;
  }
  const wrapped = async (...args: unknown[]) => {
    try {
      return await (original as (...fnArgs: unknown[]) => Promise<unknown>)(...args);
    } catch (err) {
      traceFailure(String(name), args[0], err);
      throw err;
    }
  };
  Object.defineProperty(fs.promises, name, {
    value: wrapped,
    configurable: true,
    writable: true,
  });
}

export function installStartupFsDiagnostics(): void {
  if (!ENABLED) {
    return;
  }
  const state = getState();
  if (state.installed) {
    return;
  }
  state.installed = true;
  for (const method of [
    "access",
    "lstat",
    "mkdir",
    "open",
    "opendir",
    "readFile",
    "readdir",
    "realpath",
    "rename",
    "rm",
    "stat",
    "unlink",
  ] as const) {
    wrapAsyncMethod(method);
  }
  process.stderr.write("[startup-fs] diagnostics enabled\n");
}

