import fs from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withStateDirEnv } from "../../test-helpers/state-dir-env.js";
import { resolveConversationPaths } from "./local-store.js";
import { maybeMirrorSolitaireSnapshot } from "./mirror.js";
import * as pythonPipeline from "./python-pipeline.js";
import * as tsPipeline from "./ts-pipeline.js";

describe("solitaire mirror", () => {
  afterEach(() => {
    delete process.env.OPENCLAW_SOLITAIRE_LOCAL_STORE_ENABLED;
    delete process.env.OPENCLAW_SOLITAIRE_PYTHON_PIPELINE_ENABLED;
    delete process.env.OPENCLAW_SOLITAIRE_TS_PIPELINE_ENABLED;
    delete process.env.OPENCLAW_STATE_DIR;
    delete process.env.CLAWDBOT_STATE_DIR;
  });

  it("writes local mirror files for group snapshot when feature flag enabled", async () => {
    await withStateDirEnv("openclaw-solitaire-mirror-", async () => {
      process.env.OPENCLAW_SOLITAIRE_LOCAL_STORE_ENABLED = "1";
      const msg = {
        chatType: "group",
        body: "2. Harry 2\n3. Scott 2\n4. Belinda 4",
        from: "120363425450016342@g.us",
        conversationId: "120363425450016342@g.us",
        accountId: "default",
        timestamp: Date.now(),
      };

      await maybeMirrorSolitaireSnapshot(msg as never);

      const paths = resolveConversationPaths({
        channel: "whatsapp",
        conversationId: "120363425450016342@g.us",
      });
      const snapshot = JSON.parse(await fs.readFile(paths.snapshotPath, "utf8")) as Record<string, unknown>;
      const lines = JSON.parse(await fs.readFile(paths.linesPath, "utf8")) as Record<string, unknown>;
      const provisional = JSON.parse(
        await fs.readFile(paths.provisionalOrdersPath, "utf8"),
      ) as Record<string, unknown>;
      const audit = await fs.readFile(paths.auditPath, "utf8");

      expect(snapshot.snapshot_hash).toBeTypeOf("string");
      expect((lines.lines as Record<string, unknown>)["2"]).toBeTruthy();
      expect(Array.isArray(provisional.orders)).toBe(true);
      expect(audit).toContain("snapshot_mirrored");
    });
  });

  it("does nothing when feature flag is disabled", async () => {
    await withStateDirEnv("openclaw-solitaire-mirror-off-", async () => {
      const msg = {
        chatType: "group",
        body: "2. Harry 2",
        from: "120363425450016342@g.us",
        conversationId: "120363425450016342@g.us",
      };

      await maybeMirrorSolitaireSnapshot(msg as never);

      const paths = resolveConversationPaths({
        channel: "whatsapp",
        conversationId: "120363425450016342@g.us",
      });
      await expect(fs.access(paths.snapshotPath)).rejects.toBeTruthy();
      await expect(fs.access(paths.linesPath)).rejects.toBeTruthy();
    });
  });

  it("uses python pipeline orders when the bridge is enabled", async () => {
    await withStateDirEnv("openclaw-solitaire-mirror-python-", async () => {
      process.env.OPENCLAW_SOLITAIRE_LOCAL_STORE_ENABLED = "1";
      process.env.OPENCLAW_SOLITAIRE_PYTHON_PIPELINE_ENABLED = "1";

      const spy = vi
        .spyOn(pythonPipeline, "maybeParseSnapshotWithPythonPipeline")
        .mockResolvedValue([
          {
            local_order_id: "sol-py-2-0",
            seq_hint: 2,
            buyer_name: "Harry",
            buyer_name_normalized: "harry",
            quantity: 1,
            raw_line: "2. Harry 香梨 1",
            normalized_line: "2. Harry 香梨 1",
            status: "active",
            match_confidence: "python_llm_pipeline",
            items: [
              {
                group_buy_item_id: "gbi-pear",
                product_name: "玉露香梨",
                product_code: "P-PEAR",
                quantity: 1,
                variant_name: "1箱",
              },
            ],
          },
        ]);

      try {
        const msg = {
          chatType: "group",
          body: "👉 接龙[2603L00001004]开始：\n2. Harry 香梨 1",
          from: "120363425450016342@g.us",
          conversationId: "120363425450016342@g.us",
          accountId: "default",
          timestamp: Date.now(),
        };

        await maybeMirrorSolitaireSnapshot(msg as never);

        const paths = resolveConversationPaths({
          channel: "whatsapp",
          conversationId: "120363425450016342@g.us",
        });
        const provisional = JSON.parse(
          await fs.readFile(paths.provisionalOrdersPath, "utf8"),
        ) as { orders: Array<{ match_confidence?: string; items?: Array<{ product_code?: string }> }> };

        expect(provisional.orders[0]?.match_confidence).toBe("python_llm_pipeline");
        expect(provisional.orders[0]?.items?.[0]?.product_code).toBe("P-PEAR");
      } finally {
        spy.mockRestore();
      }
    });
  });

  it("prefers ts pipeline orders before python bridge when enabled", async () => {
    await withStateDirEnv("openclaw-solitaire-mirror-ts-", async () => {
      process.env.OPENCLAW_SOLITAIRE_LOCAL_STORE_ENABLED = "1";
      process.env.OPENCLAW_SOLITAIRE_TS_PIPELINE_ENABLED = "1";

      const tsSpy = vi.spyOn(tsPipeline, "maybeParseSnapshotWithTsPipeline").mockResolvedValue([
        {
          local_order_id: "sol-ts-2-0",
          seq_hint: 2,
          buyer_name: "Harry",
          buyer_name_normalized: "harry",
          quantity: 2,
          raw_line: "2. Harry 柑2",
          normalized_line: "2|harry 柑2",
          status: "active",
          match_confidence: "ts_llm_pipeline",
          items: [
            {
              group_buy_item_id: "gbi-gift",
              product_name: "沃柑礼盒",
              product_code: "P0002",
              quantity: 2,
              variant_name: "1箱",
            },
          ],
        },
      ]);
      const pySpy = vi.spyOn(pythonPipeline, "maybeParseSnapshotWithPythonPipeline").mockResolvedValue(null);

      try {
        const msg = {
          chatType: "group",
          body: "👉 接龙[2603L00001004]开始：\n2. Harry 柑2",
          from: "120363425450016342@g.us",
          conversationId: "120363425450016342@g.us",
          accountId: "default",
          timestamp: Date.now(),
        };

        await maybeMirrorSolitaireSnapshot(msg as never);

        const paths = resolveConversationPaths({
          channel: "whatsapp",
          conversationId: "120363425450016342@g.us",
        });
        const provisional = JSON.parse(
          await fs.readFile(paths.provisionalOrdersPath, "utf8"),
        ) as { orders: Array<{ match_confidence?: string; items?: Array<{ product_code?: string }> }> };

        expect(tsSpy).toHaveBeenCalledTimes(1);
        expect(pySpy).not.toHaveBeenCalled();
        expect(provisional.orders[0]?.match_confidence).toBe("ts_llm_pipeline");
        expect(provisional.orders[0]?.items?.[0]?.product_code).toBe("P0002");
      } finally {
        tsSpy.mockRestore();
        pySpy.mockRestore();
      }
    });
  });
});
