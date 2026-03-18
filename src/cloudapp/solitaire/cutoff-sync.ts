import {
  CUTOFF_STATE_FILE,
  appendConversationAuditLine,
  readConversationFile,
  writeConversationFile,
  type ConversationRef,
} from "./local-store.js";
import {
  evaluateCutoffState,
  type CutoffItemRequest,
  type CutoffOrderLine,
  type ItemAvailability,
  type LineShortfall,
} from "./cutoff-engine.js";
import { buildCutoffNotificationPlan, sendCutoffNotification } from "./cutoff-notifier.js";
import type { GroupBuyLookup, ProvisionalOrder, ProvisionalPayload } from "./types.js";

type StockStatusPayload = {
  group_buy_id: string;
  group_code?: string;
  items?: Array<{
    group_buy_item_id?: string;
    product_name?: string;
    available_stock?: number;
  }>;
};

type PreviousCutoffState = {
  shortfalls?: LineShortfall[];
};

type InventoryAdjustPayload = {
  results?: Array<{
    group_buy_item_id?: string;
    product_name?: string;
    applied_qty?: number | string;
  }>;
};

export async function maybeEvaluateCutoffState(input: {
  ref: ConversationRef;
  groupBuy: GroupBuyLookup;
  provisional: ProvisionalPayload;
  snapshotHash: string;
  rawText: string;
  inventoryAdjustResponse?: unknown;
}): Promise<void> {
  const stockStatus = await fetchStockStatus(input.groupBuy.id);
  if (!stockStatus.ok) {
    await appendConversationAuditLine(input.ref, {
      event: "cutoff_evaluation_skipped",
      snapshot_hash: input.snapshotHash,
      reason: "stock_status_failed",
      status: stockStatus.status,
      error: stockStatus.error,
    });
    return;
  }

  const previousState = await readConversationFile<PreviousCutoffState>(input.ref, CUTOFF_STATE_FILE);
  const reservationAvailability = buildAvailabilityFromInventoryAdjust(input.inventoryAdjustResponse);
  const evaluation = evaluateCutoffState({
    orders: buildCutoffOrders(input.provisional.orders, input.groupBuy),
    availability: reservationAvailability.length > 0 ? reservationAvailability : buildAvailability(stockStatus.data),
    previousShortfalls: Array.isArray(previousState?.shortfalls) ? previousState.shortfalls : [],
  });

  await writeConversationFile(input.ref, CUTOFF_STATE_FILE, {
    version: 1,
    updated_at: new Date().toISOString(),
    snapshot_hash: input.snapshotHash,
    shortfalls: evaluation.shortfalls,
    recovered_shortfalls: evaluation.recoveredShortfalls,
    line_annotations: evaluation.lineAnnotations,
    product_cutoff_notices: evaluation.productCutoffNotices,
  });

  await appendConversationAuditLine(input.ref, {
    event: "cutoff_evaluated",
    snapshot_hash: input.snapshotHash,
    shortfall_count: evaluation.shortfalls.length,
    recovered_shortfall_count: evaluation.recoveredShortfalls.length,
    cutoff_item_count: Object.keys(evaluation.productCutoffNotices).length,
  });

  const notificationPlan = buildCutoffNotificationPlan({
    rawText: input.rawText,
    previousState,
    shortfalls: evaluation.shortfalls,
    recoveredShortfalls: evaluation.recoveredShortfalls,
    productCutoffNotices: evaluation.productCutoffNotices,
    lineAnnotations: evaluation.lineAnnotations,
  });

  if (!notificationPlan.hasChanges || !notificationEnabled()) {
    return;
  }

  const notificationResult = await sendCutoffNotification({
    ref: input.ref,
    text: notificationPlan.text,
  });
  await appendConversationAuditLine(input.ref, notificationResult.ok
    ? {
        event: "cutoff_notification_sent",
        snapshot_hash: input.snapshotHash,
        new_product_notice_count: notificationPlan.newProductNotices.length,
        changed_shortfall_count: notificationPlan.changedShortfalls.length,
        recovered_shortfall_count: notificationPlan.recoveredShortfalls.length,
      }
    : {
        event: "cutoff_notification_failed",
        snapshot_hash: input.snapshotHash,
        new_product_notice_count: notificationPlan.newProductNotices.length,
        changed_shortfall_count: notificationPlan.changedShortfalls.length,
        recovered_shortfall_count: notificationPlan.recoveredShortfalls.length,
        error: notificationResult.error,
      });
}

export function buildCutoffOrders(
  orders: ProvisionalOrder[],
  groupBuy: GroupBuyLookup,
): CutoffOrderLine[] {
  const singleItem = groupBuy.group_buy_items.length === 1 ? groupBuy.group_buy_items[0] : null;
  return orders
    .filter((order) => order.status !== "removed")
    .map((order) => {
      const items = Array.isArray(order.items) && order.items.length > 0
        ? order.items.map(toCutoffRequest)
        : singleItem
          ? [
              {
                itemId: String(singleItem.id || "").trim(),
                productName: String(singleItem.product_name || singleItem.product?.name || "unknown"),
                requestedQty: sanitizeQuantity(order.quantity),
              },
            ].filter((item) => item.itemId)
          : [];

      return {
        localOrderId: order.local_order_id,
        seqHint: order.seq_hint,
        buyerName: order.buyer_name,
        rawLine: order.raw_line,
        items,
      };
    });
}

function buildAvailability(payload: StockStatusPayload): ItemAvailability[] {
  return (payload.items || [])
    .map((item) => ({
      itemId: String(item.group_buy_item_id || "").trim(),
      productName: String(item.product_name || "unknown"),
      availableQty: sanitizeQuantity(Number(item.available_stock || 0)),
    }))
    .filter((item) => item.itemId);
}

function buildAvailabilityFromInventoryAdjust(payload: unknown): ItemAvailability[] {
  const results = Array.isArray((payload as InventoryAdjustPayload | null | undefined)?.results)
    ? (payload as InventoryAdjustPayload).results!
    : [];
  return results
    .map((item) => ({
      itemId: String(item.group_buy_item_id || "").trim(),
      productName: String(item.product_name || "unknown"),
      availableQty: sanitizeQuantity(Number(item.applied_qty || 0)),
    }))
    .filter((item) => item.itemId && item.availableQty >= 0);
}

function toCutoffRequest(item: NonNullable<ProvisionalOrder["items"]>[number]): CutoffItemRequest {
  return {
    itemId: String(item.group_buy_item_id || "").trim(),
    productName: String(item.product_name || "unknown"),
    requestedQty: sanitizeQuantity(item.quantity),
  };
}

async function fetchStockStatus(
  groupBuyId: string,
): Promise<{ ok: true; data: StockStatusPayload } | { ok: false; status: number; error: string }> {
  const base = (process.env.CLOUDAPP_API_BASE_URL || "http://127.0.0.1:3000/api/v1").replace(/\/+$/, "");
  const response = await fetch(`${base}/group_buys/${encodeURIComponent(groupBuyId)}/stock_status`, {
    method: "GET",
    headers: buildHeaders(),
  });

  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error: (await safeReadBody(response)) || `HTTP ${response.status}`,
    };
  }

  return { ok: true, data: (await response.json()) as StockStatusPayload };
}

function buildHeaders(): Record<string, string> {
  const bearer = String(process.env.CLOUDAPP_API_BEARER_TOKEN || "").trim();
  return bearer ? { authorization: `Bearer ${bearer}` } : {};
}

async function safeReadBody(response: Response): Promise<string> {
  try {
    return (await response.text()).trim().slice(0, 500);
  } catch {
    return "";
  }
}

function sanitizeQuantity(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return 0;
  }
  return Math.round(num * 1000) / 1000;
}

function notificationEnabled(): boolean {
  return process.env.OPENCLAW_SOLITAIRE_CUTOFF_NOTIFY_ENABLED !== "0";
}
