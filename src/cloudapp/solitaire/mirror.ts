import crypto from "node:crypto";
import type { WebInboundMsg } from "../../web/auto-reply/types.js";
import {
  LINES_FILE,
  PROVISIONAL_ORDERS_FILE,
  SNAPSHOT_FILE,
  appendConversationAuditLine,
  writeConversationFile,
} from "./local-store.js";
import { parseSolitaireLine } from "./itemized-parser.js";
import { maybeParseSnapshotWithPythonPipeline } from "./python-pipeline.js";
import { extractSeqLinesFromSnapshot } from "./reconcile.js";
import { extractGroupBuyCodeFromSnapshot, lookupGroupBuyByCode, maybeSyncInventoryReservation } from "./reservation-sync.js";
import { maybeParseSnapshotWithTsPipeline } from "./ts-pipeline.js";

export async function maybeMirrorSolitaireSnapshot(msg: WebInboundMsg): Promise<void> {
  if (!localStoreEnabled()) {
    console.warn("[solitaire.mirror] skip: local store disabled");
    return;
  }
  if (msg.chatType !== "group") {
    console.warn("[solitaire.mirror] skip: not a group message");
    return;
  }
  const conversationId = (msg.conversationId || msg.from || "").trim();
  if (!conversationId) {
    console.warn("[solitaire.mirror] skip: missing conversation id");
    return;
  }
  const text = (msg.body || "").trim();
  if (!text) {
    console.warn("[solitaire.mirror] skip: empty body");
    return;
  }

  const seqLines = extractSeqLinesFromSnapshot(text);
  if (seqLines.length === 0) {
    console.warn(
      `[solitaire.mirror] skip: no seq lines conversation=${conversationId} body_preview=${text.slice(0, 120)}`,
    );
    return;
  }

  const ref = { channel: "whatsapp", conversationId };
  const snapshotHash = `sha256:${crypto.createHash("sha256").update(text).digest("hex")}`;
  const messageId = inferMessageId(msg);
  const groupBuyCode = extractGroupBuyCodeFromSnapshot(text);
  const groupBuyLookup =
    groupBuyCode ? await lookupGroupBuyByCode(groupBuyCode).catch(() => ({ ok: false as const })) : null;
  const groupBuy = groupBuyLookup && groupBuyLookup.ok ? groupBuyLookup.data : undefined;
  console.warn(
    `[solitaire.mirror] begin conversation=${conversationId} message_id=${messageId} group_buy_code=${groupBuyCode || "none"} seq_lines=${seqLines.length} lookup_ok=${groupBuyLookup ? String(groupBuyLookup.ok) : "none"}`,
  );

  const snapshot = {
    version: 1,
    channel: "whatsapp",
    conversation_id: conversationId,
    account_id: msg.accountId ?? "default",
    message_id: messageId,
    snapshot_hash: snapshotHash,
    raw_text: text,
    received_at: new Date().toISOString(),
    committed: false,
  };

  const lines = {
    version: 1,
    snapshot_hash: snapshotHash,
    lines: Object.fromEntries(
      seqLines.map((line) => [
        String(line.seqHint),
        {
          seq_hint: line.seqHint,
          raw_line: line.rawLine,
          normalized_line: line.normalizedLine,
          status: "active",
        },
      ]),
    ),
  };

  const tsOrders = await maybeParseSnapshotWithTsPipeline({
    rawText: text,
    seqLines,
    groupBuy,
  });
  const pythonOrders = tsOrders
    ? null
    : await maybeParseSnapshotWithPythonPipeline({
    rawText: text,
    seqLines,
    groupBuy,
  });
  const provisional = {
    version: 1,
    snapshot_hash: snapshotHash,
    orders:
      tsOrders ||
      pythonOrders ||
      seqLines.map((line) => {
        const parsed = parseSolitaireLine(line.rawLine, groupBuy);
        const localOrderId = `sol-${crypto
          .createHash("sha1")
          .update(`${conversationId}|${line.normalizedLine}`)
          .digest("hex")
          .slice(0, 16)}`;
        return {
          local_order_id: localOrderId,
          seq_hint: line.seqHint,
          buyer_name: parsed.buyerName,
          buyer_name_normalized: parsed.buyerName.toLowerCase(),
          quantity: parsed.quantity,
          raw_line: line.rawLine,
          normalized_line: line.normalizedLine,
          status: "active",
          match_confidence: parsed.matchConfidence,
          items: parsed.items,
        };
      }),
  };

  await writeConversationFile(ref, SNAPSHOT_FILE, snapshot);
  await writeConversationFile(ref, LINES_FILE, lines);
  await writeConversationFile(ref, PROVISIONAL_ORDERS_FILE, provisional);
  console.warn(
    `[solitaire.mirror] wrote snapshot conversation=${conversationId} message_id=${messageId} snapshot_hash=${snapshotHash} orders=${provisional.orders.length}`,
  );

  await maybeSyncInventoryReservation({
    ref,
    rawText: text,
    snapshotHash,
    provisional,
  });
  console.warn(
    `[solitaire.mirror] synced reservation conversation=${conversationId} message_id=${messageId} snapshot_hash=${snapshotHash}`,
  );

  await appendConversationAuditLine(ref, {
    event: "snapshot_mirrored",
    message_id: messageId,
    line_count: seqLines.length,
    snapshot_hash: snapshotHash,
  });
}

function localStoreEnabled(): boolean {
  return process.env.OPENCLAW_SOLITAIRE_LOCAL_STORE_ENABLED === "1";
}

function inferMessageId(msg: WebInboundMsg): string {
  const maybeMessageId = (msg as { messageId?: unknown }).messageId;
  const explicit = [msg.id, maybeMessageId]
    .map((value) => String(value || "").trim())
    .find((value) => value.length > 0);
  if (explicit) {
    return explicit;
  }
  const seed = `${msg.from || ""}|${msg.conversationId || ""}|${msg.timestamp || ""}|${msg.body || ""}`;
  const digest = crypto.createHash("sha1").update(seed).digest("hex").slice(0, 24);
  return `oc-local-${digest}`;
}
