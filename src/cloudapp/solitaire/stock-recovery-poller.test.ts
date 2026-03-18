import { afterEach, describe, expect, it, vi } from "vitest";
import { reevaluateConversation } from "./stock-recovery-poller.js";

const {
  readConversationFile,
  appendConversationAuditLine,
  lookupGroupBuyByCode,
  maybeSyncInventoryReservation,
  maybeEvaluateCutoffState,
} = vi.hoisted(() => ({
  readConversationFile: vi.fn(),
  appendConversationAuditLine: vi.fn(),
  lookupGroupBuyByCode: vi.fn(),
  maybeSyncInventoryReservation: vi.fn(),
  maybeEvaluateCutoffState: vi.fn(),
}));

vi.mock("./local-store.js", () => ({
  SNAPSHOT_FILE: "snapshot.json",
  PROVISIONAL_ORDERS_FILE: "provisional-orders.json",
  listConversationRefs: vi.fn(),
  readConversationFile,
  appendConversationAuditLine,
}));

vi.mock("./reservation-sync.js", () => ({
  extractGroupBuyCodeFromSnapshot: (rawText: string) => {
    const match = rawText.match(/接龙\s*\[\s*([A-Za-z0-9]+)\s*\]/u);
    return match ? String(match[1]).trim().toUpperCase() : null;
  },
  lookupGroupBuyByCode,
  maybeSyncInventoryReservation,
}));

vi.mock("./cutoff-sync.js", () => ({
  maybeEvaluateCutoffState,
}));

describe("reevaluateConversation", () => {
  afterEach(() => {
    vi.clearAllMocks();
    delete process.env.OPENCLAW_SOLITAIRE_RESERVATION_SYNC_ENABLED;
  });

  it("re-runs reservation sync before cutoff when reservation sync is enabled", async () => {
    process.env.OPENCLAW_SOLITAIRE_RESERVATION_SYNC_ENABLED = "1";
    readConversationFile
      .mockResolvedValueOnce({
        snapshot_hash: "sha256:test",
        raw_text: "👉 接龙[2603L00001004]开始：\n1. Harry 香梨 2",
      })
      .mockResolvedValueOnce({
        version: 1,
        snapshot_hash: "sha256:test",
        orders: [{ local_order_id: "sol-1" }],
      });
    lookupGroupBuyByCode.mockResolvedValue({
      ok: true,
      data: { id: "gb-1", code: "2603L00001004", group_buy_items: [] },
    });

    await reevaluateConversation({ channel: "whatsapp", conversationId: "group-1", key: "whatsapp__group-1" });

    expect(maybeSyncInventoryReservation).toHaveBeenCalledWith({
      ref: { channel: "whatsapp", conversationId: "group-1", key: "whatsapp__group-1" },
      rawText: "👉 接龙[2603L00001004]开始：\n1. Harry 香梨 2",
      snapshotHash: "sha256:test",
      provisional: {
        version: 1,
        snapshot_hash: "sha256:test",
        orders: [{ local_order_id: "sol-1" }],
      },
    });
    expect(maybeEvaluateCutoffState).not.toHaveBeenCalled();
    expect(appendConversationAuditLine).toHaveBeenCalledWith(
      { channel: "whatsapp", conversationId: "group-1", key: "whatsapp__group-1" },
      {
        event: "cutoff_repolled",
        snapshot_hash: "sha256:test",
        group_buy_code: "2603L00001004",
      },
    );
  });

  it("falls back to cutoff-only reevaluation when reservation sync is disabled", async () => {
    readConversationFile
      .mockResolvedValueOnce({
        snapshot_hash: "sha256:test",
        raw_text: "👉 接龙[2603L00001004]开始：\n1. Harry 香梨 2",
      })
      .mockResolvedValueOnce({
        version: 1,
        snapshot_hash: "sha256:test",
        orders: [{ local_order_id: "sol-1" }],
      });
    lookupGroupBuyByCode.mockResolvedValue({
      ok: true,
      data: { id: "gb-1", code: "2603L00001004", group_buy_items: [] },
    });

    await reevaluateConversation({ channel: "whatsapp", conversationId: "group-1", key: "whatsapp__group-1" });

    expect(maybeSyncInventoryReservation).not.toHaveBeenCalled();
    expect(maybeEvaluateCutoffState).toHaveBeenCalledWith({
      ref: { channel: "whatsapp", conversationId: "group-1", key: "whatsapp__group-1" },
      groupBuy: { id: "gb-1", code: "2603L00001004", group_buy_items: [] },
      provisional: {
        version: 1,
        snapshot_hash: "sha256:test",
        orders: [{ local_order_id: "sol-1" }],
      },
      snapshotHash: "sha256:test",
      rawText: "👉 接龙[2603L00001004]开始：\n1. Harry 香梨 2",
    });
  });
});
