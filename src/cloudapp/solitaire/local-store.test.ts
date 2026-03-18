import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { withStateDirEnv } from "../../test-helpers/state-dir-env.js";
import {
  LINES_FILE,
  PROVISIONAL_ORDERS_FILE,
  RESERVATION_STATE_FILE,
  SNAPSHOT_FILE,
  appendConversationAuditLine,
  normalizeConversationKey,
  readConversationFile,
  resolveConversationPaths,
  resolveSolitaireRootDir,
  withConversationLock,
  writeConversationFile,
} from "./local-store.js";

describe("solitaire local store", () => {
  afterEach(() => {
    delete process.env.OPENCLAW_STATE_DIR;
    delete process.env.CLAWDBOT_STATE_DIR;
  });

  it("writes and reads conversation json files atomically", async () => {
    await withStateDirEnv("openclaw-solitaire-store-", async ({ stateDir }) => {
      const ref = {
        channel: "whatsapp",
        conversationId: "120363425450016342@g.us",
      };
      await writeConversationFile(ref, SNAPSHOT_FILE, { version: 1, text: "hello" });
      await writeConversationFile(ref, LINES_FILE, { version: 1, lines: { "1": "1. A 1" } });
      await writeConversationFile(ref, PROVISIONAL_ORDERS_FILE, {
        version: 1,
        orders: [{ local_order_id: "sol-1", qty: 1 }],
      });
      await writeConversationFile(ref, RESERVATION_STATE_FILE, {
        version: 1,
        dirty: false,
      });

      const snapshot = await readConversationFile<{ version: number; text: string }>(ref, SNAPSHOT_FILE);
      const lines = await readConversationFile<{ lines: Record<string, string> }>(ref, LINES_FILE);
      const provisional = await readConversationFile<{ orders: Array<{ local_order_id: string }> }>(
        ref,
        PROVISIONAL_ORDERS_FILE,
      );
      const reservation = await readConversationFile<{ dirty: boolean }>(ref, RESERVATION_STATE_FILE);

      expect(snapshot?.text).toBe("hello");
      expect(lines?.lines["1"]).toBe("1. A 1");
      expect(provisional?.orders[0]?.local_order_id).toBe("sol-1");
      expect(reservation?.dirty).toBe(false);

      const key = normalizeConversationKey(ref);
      const expectedDir = path.join(stateDir, "cloudapp", "solitaire", "conversations", key);
      const snapshotPath = path.join(expectedDir, SNAPSHOT_FILE);
      expect(await fs.readFile(snapshotPath, "utf8")).toContain("\"text\": \"hello\"");
      expect(resolveSolitaireRootDir()).toBe(path.join(stateDir, "cloudapp", "solitaire", "conversations"));
    });
  });

  it("serializes concurrent writes via lock", async () => {
    await withStateDirEnv("openclaw-solitaire-lock-", async () => {
      const ref = {
        channel: "whatsapp",
        conversationId: "group-1@g.us",
      };
      const runs: string[] = [];

      const first = withConversationLock(ref, async () => {
        runs.push("a:start");
        await new Promise((resolve) => setTimeout(resolve, 80));
        runs.push("a:end");
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      const second = withConversationLock(ref, async () => {
        runs.push("b:start");
        runs.push("b:end");
      });
      await Promise.all([first, second]);

      expect(runs).toContain("a:start");
      expect(runs).toContain("a:end");
      expect(runs).toContain("b:start");
      expect(runs).toContain("b:end");
      expect(runs.indexOf("a:end")).toBeLessThan(runs.indexOf("b:start"));
    });
  });

  it("appends audit events as jsonl", async () => {
    await withStateDirEnv("openclaw-solitaire-audit-", async () => {
      const ref = {
        channel: "whatsapp",
        conversationId: "group-2@g.us",
      };
      await appendConversationAuditLine(ref, { event: "snapshot_received", message_id: "oc-in-1" });
      await appendConversationAuditLine(ref, { event: "reconcile_done", changed: 2 });

      const paths = resolveConversationPaths(ref);
      const content = await fs.readFile(paths.auditPath, "utf8");
      const lines = content
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);

      expect(lines.length).toBe(2);
      expect(lines[0]?.event).toBe("snapshot_received");
      expect(lines[1]?.event).toBe("reconcile_done");
      expect(typeof lines[0]?.ts).toBe("string");
    });
  });
});
