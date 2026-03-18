import fs from "node:fs/promises";
import path from "node:path";
import { resolveConfigDir } from "../../utils.js";

export const SOLITAIRE_SUBDIR = path.join("cloudapp", "solitaire", "conversations");
export const SNAPSHOT_FILE = "snapshot.json";
export const LINES_FILE = "lines.json";
export const PROVISIONAL_ORDERS_FILE = "provisional-orders.json";
export const RESERVATION_STATE_FILE = "reservation-state.json";
export const CUTOFF_STATE_FILE = "cutoff-state.json";
export const AUDIT_FILE = "audit.jsonl";

const LOCK_DIR = ".lock";
const LOCK_RETRY_MS = 40;
const LOCK_TIMEOUT_MS = 5000;

export type LocalStoreFileName =
  | typeof SNAPSHOT_FILE
  | typeof LINES_FILE
  | typeof PROVISIONAL_ORDERS_FILE
  | typeof RESERVATION_STATE_FILE
  | typeof CUTOFF_STATE_FILE;

export type ConversationRef = {
  channel: string;
  conversationId: string;
};

export type ConversationPaths = {
  rootDir: string;
  conversationDir: string;
  lockDir: string;
  snapshotPath: string;
  linesPath: string;
  provisionalOrdersPath: string;
  reservationStatePath: string;
  cutoffStatePath: string;
  auditPath: string;
};

export function resolveSolitaireRootDir(): string {
  return path.join(resolveConfigDir(), SOLITAIRE_SUBDIR);
}

export function normalizeConversationKey(ref: ConversationRef): string {
  const channel = normalizePathToken(ref.channel || "unknown");
  const conversation = normalizePathToken(ref.conversationId || "unknown");
  return `${channel}__${conversation}`;
}

export function resolveConversationPaths(ref: ConversationRef): ConversationPaths {
  const rootDir = resolveSolitaireRootDir();
  const conversationDir = path.join(rootDir, normalizeConversationKey(ref));
  return {
    rootDir,
    conversationDir,
    lockDir: path.join(conversationDir, LOCK_DIR),
    snapshotPath: path.join(conversationDir, SNAPSHOT_FILE),
    linesPath: path.join(conversationDir, LINES_FILE),
    provisionalOrdersPath: path.join(conversationDir, PROVISIONAL_ORDERS_FILE),
    reservationStatePath: path.join(conversationDir, RESERVATION_STATE_FILE),
    cutoffStatePath: path.join(conversationDir, CUTOFF_STATE_FILE),
    auditPath: path.join(conversationDir, AUDIT_FILE),
  };
}

export async function ensureConversationDir(ref: ConversationRef): Promise<ConversationPaths> {
  const paths = resolveConversationPaths(ref);
  await fs.mkdir(paths.conversationDir, { recursive: true, mode: 0o700 });
  return paths;
}

export async function withConversationLock<T>(
  ref: ConversationRef,
  fn: (paths: ConversationPaths) => Promise<T>,
  options: { timeoutMs?: number; retryMs?: number } = {},
): Promise<T> {
  const timeoutMs = Math.max(0, options.timeoutMs ?? LOCK_TIMEOUT_MS);
  const retryMs = Math.max(1, options.retryMs ?? LOCK_RETRY_MS);
  const paths = await ensureConversationDir(ref);
  const startedAt = Date.now();

  while (true) {
    try {
      await fs.mkdir(paths.lockDir, { mode: 0o700 });
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code !== "EEXIST") {
        throw err;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        throw new Error(`local-store lock timeout for ${paths.conversationDir}`);
      }
      await sleep(retryMs);
    }
  }

  try {
    return await fn(paths);
  } finally {
    await fs.rm(paths.lockDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function readConversationFile<T>(
  ref: ConversationRef,
  fileName: LocalStoreFileName,
): Promise<T | null> {
  const paths = resolveConversationPaths(ref);
  const filePath = resolveFilePath(paths, fileName);
  try {
    const content = await fs.readFile(filePath, "utf8");
    return JSON.parse(content) as T;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

export async function writeConversationFile<T>(
  ref: ConversationRef,
  fileName: LocalStoreFileName,
  value: T,
): Promise<void> {
  await withConversationLock(ref, async (paths) => {
    const filePath = resolveFilePath(paths, fileName);
    await writeJsonAtomic(filePath, value);
  });
}

export async function appendConversationAuditLine(
  ref: ConversationRef,
  event: Record<string, unknown>,
): Promise<void> {
  await withConversationLock(ref, async (paths) => {
    const envelope = {
      ts: new Date().toISOString(),
      ...event,
    };
    await fs.appendFile(paths.auditPath, `${JSON.stringify(envelope)}\n`, {
      encoding: "utf8",
      mode: 0o600,
      flag: "a",
    });
  });
}

export async function listConversationRefs(channel?: string): Promise<ConversationRef[]> {
  const rootDir = resolveSolitaireRootDir();
  try {
    const entries = await fs.readdir(rootDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => parseConversationKey(entry.name))
      .filter((ref): ref is ConversationRef => Boolean(ref))
      .filter((ref) => !channel || ref.channel === channel);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      return [];
    }
    throw err;
  }
}

async function writeJsonAtomic<T>(targetPath: string, value: T): Promise<void> {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const tempName = `.${base}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2)}.tmp`;
  const tempPath = path.join(dir, tempName);
  const content = `${JSON.stringify(value, null, 2)}\n`;
  await fs.writeFile(tempPath, content, { encoding: "utf8", mode: 0o600, flag: "w" });
  await fs.rename(tempPath, targetPath);
}

function resolveFilePath(paths: ConversationPaths, fileName: LocalStoreFileName): string {
  switch (fileName) {
    case SNAPSHOT_FILE:
      return paths.snapshotPath;
    case LINES_FILE:
      return paths.linesPath;
    case PROVISIONAL_ORDERS_FILE:
      return paths.provisionalOrdersPath;
    case RESERVATION_STATE_FILE:
      return paths.reservationStatePath;
    case CUTOFF_STATE_FILE:
      return paths.cutoffStatePath;
    default:
      return path.join(paths.conversationDir, fileName);
  }
}

function normalizePathToken(input: string): string {
  const trimmed = String(input).trim();
  if (!trimmed) {
    return "unknown";
  }
  return trimmed
    .replace(/\s+/g, "_")
    .replace(/[^A-Za-z0-9@._:+-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function parseConversationKey(key: string): ConversationRef | null {
  const idx = key.indexOf("__");
  if (idx <= 0 || idx >= key.length - 2) {
    return null;
  }
  return {
    channel: key.slice(0, idx),
    conversationId: key.slice(idx + 2),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
