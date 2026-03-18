import {
  RESERVATION_STATE_FILE,
  appendConversationAuditLine,
  writeConversationFile,
  type ConversationRef,
} from "./local-store.js";
import { maybeEvaluateCutoffState } from "./cutoff-sync.js";
import type { GroupBuyLookup, ProvisionalOrder, ProvisionalPayload } from "./types.js";

type SyncInput = {
  ref: ConversationRef;
  rawText: string;
  snapshotHash: string;
  provisional: ProvisionalPayload;
};

export async function maybeSyncInventoryReservation(input: SyncInput): Promise<void> {
  if (!reservationSyncEnabled()) {
    return;
  }

  const groupBuyCode = extractGroupBuyCodeFromSnapshot(input.rawText);
  if (!groupBuyCode) {
    await markReservationState(input.ref, {
      synced: false,
      reason: "group_buy_code_not_found",
      snapshot_hash: input.snapshotHash,
    });
    return;
  }

  const lookup = await lookupGroupBuyByCode(groupBuyCode);
  if (!lookup.ok) {
    await markReservationState(input.ref, {
      synced: false,
      reason: "group_buy_lookup_failed",
      snapshot_hash: input.snapshotHash,
      group_buy_code: groupBuyCode,
      error: lookup.error,
      status: lookup.status,
    });
    return;
  }

  const groupBuy = lookup.data;
  if (!groupBuy || !Array.isArray(groupBuy.group_buy_items) || groupBuy.group_buy_items.length === 0) {
    await markReservationState(input.ref, {
      synced: false,
      reason: "group_buy_items_missing",
      snapshot_hash: input.snapshotHash,
      group_buy_code: groupBuyCode,
      group_buy_id: groupBuy?.id,
      item_count: Array.isArray(groupBuy?.group_buy_items) ? groupBuy.group_buy_items.length : 0,
    });
    return;
  }

  const reservations = buildReservationRequests(input.provisional.orders, groupBuy);
  if (reservations.length === 0) {
    await markReservationState(input.ref, {
      synced: false,
      reason: "reservation_requests_empty",
      snapshot_hash: input.snapshotHash,
      group_buy_code: groupBuyCode,
      group_buy_id: groupBuy.id,
    });
    return;
  }

  const requestedQuantity = reservations.reduce((sum, item) => sum + sanitizeQuantity(item.quantity), 0);
  const botCode = resolveBotCode();
  if (!botCode) {
    await markReservationState(input.ref, {
      synced: false,
      reason: "bot_code_missing",
      snapshot_hash: input.snapshotHash,
      group_buy_code: groupBuyCode,
      group_buy_id: groupBuy.id,
    });
    return;
  }

  const result = await postInventoryAdjust({
    groupBuyId: groupBuy.id,
    botCode,
    reservations,
  });

  if (!result.ok) {
    await markReservationState(input.ref, {
      synced: false,
      reason: "inventory_adjust_failed",
      snapshot_hash: input.snapshotHash,
      group_buy_code: groupBuyCode,
      group_buy_id: groupBuy.id,
      reservation_count: reservations.length,
      requested_quantity: requestedQuantity,
      status: result.status,
      error: result.error,
    });
    return;
  }

  const statsPayload = buildBotStatsPayload({
    groupBuy,
    provisional: input.provisional,
  });
  const statsResult = await postUpdateBotStats({
    groupBuyId: groupBuy.id,
    orderCount: statsPayload.order_count,
    totalAmount: statsPayload.total_amount,
    items: statsPayload.items,
  });

  await markReservationState(input.ref, {
    synced: true,
    reason: "inventory_adjust_ok",
    snapshot_hash: input.snapshotHash,
    group_buy_code: groupBuyCode,
    group_buy_id: groupBuy.id,
    reservation_count: reservations.length,
    requested_quantity: requestedQuantity,
    stats_synced: statsResult.ok,
    stats_error: statsResult.ok ? undefined : statsResult.error,
    response: result.data,
  });

  await maybeEvaluateCutoffState({
    ref: input.ref,
    groupBuy,
    provisional: input.provisional,
    snapshotHash: input.snapshotHash,
    rawText: input.rawText,
    inventoryAdjustResponse: result.data,
  });
}

export function extractGroupBuyCodeFromSnapshot(rawText: string): string | null {
  const text = String(rawText || "");
  const match = text.match(/接龙\s*\[\s*([A-Za-z0-9]+)\s*\]/u);
  if (!match) {
    return null;
  }
  const code = String(match[1] || "").trim().toUpperCase();
  return code || null;
}

export function buildBotStatsPayload(input: {
  groupBuy: GroupBuyLookup;
  provisional: ProvisionalPayload;
}): {
  order_count: number;
  total_amount: number;
  items: Record<string, { product_name: string; quantity: number; amount: number }>;
} {
  const items = Array.isArray(input.groupBuy.group_buy_items) ? input.groupBuy.group_buy_items : [];
  const statsItems: Record<string, { product_name: string; quantity: number; amount: number }> = {};
  let totalAmount = 0;

  for (const item of items) {
    const itemId = String(item.id || "").trim();
    if (!itemId) {
      continue;
    }
    const quantity = sumActiveItemQuantity(input.provisional.orders, itemId, items.length === 1);
    if (quantity <= 0) {
      continue;
    }
    const price = resolveGroupBuyItemUnitPrice(item);
    const amount = roundMoney(quantity * price);
    totalAmount += amount;
    statsItems[itemId] = {
      product_name: String(item.product_name || item.product?.name || "unknown"),
      quantity,
      amount,
    };
  }

  return {
    order_count: countActiveOrders(input.provisional.orders),
    total_amount: roundMoney(totalAmount),
    items: statsItems,
  };
}

function reservationSyncEnabled(): boolean {
  return process.env.OPENCLAW_SOLITAIRE_RESERVATION_SYNC_ENABLED === "1";
}

function resolveApiBase(): string {
  return (process.env.CLOUDAPP_API_BASE_URL || "http://127.0.0.1:3000/api/v1").replace(/\/+$/, "");
}

function resolveBotCode(): string | null {
  const value = String(process.env.CLOUDAPP_BOT_CODE || process.env.CLOUDAPP_NODE_CODE || "").trim();
  return value || null;
}

export async function lookupGroupBuyByCode(
  code: string,
): Promise<{ ok: true; data: GroupBuyLookup } | { ok: false; status: number; error: string }> {
  const url = `${resolveApiBase()}/group_buys/find_by_code?code=${encodeURIComponent(code)}`;
  const response = await fetch(url, {
    method: "GET",
    headers: buildHeaders(),
  });

  if (!response.ok) {
    const body = await safeReadBody(response);
    return { ok: false, status: response.status, error: body || `HTTP ${response.status}` };
  }

  const json = (await response.json()) as GroupBuyLookup;
  return { ok: true, data: json };
}

async function postInventoryAdjust(input: {
  groupBuyId: string;
  botCode: string;
  reservations: Array<{ group_buy_item_id: string; quantity: number }>;
}): Promise<{ ok: true; data: unknown } | { ok: false; status: number; error: string }> {
  const url = `${resolveApiBase()}/group_buys/${encodeURIComponent(input.groupBuyId)}/inventory_adjust`;
  const response = await fetch(url, {
    method: "POST",
    headers: buildHeaders({ contentType: true }),
    body: JSON.stringify({
      bot_code: input.botCode,
      reservations: input.reservations,
    }),
  });

  if (!response.ok) {
    const body = await safeReadBody(response);
    return { ok: false, status: response.status, error: body || `HTTP ${response.status}` };
  }

  const json = (await response.json()) as unknown;
  return { ok: true, data: json };
}

async function postUpdateBotStats(input: {
  groupBuyId: string;
  orderCount: number;
  totalAmount: number;
  items: Record<string, { product_name: string; quantity: number; amount: number }>;
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const url = `${resolveApiBase()}/group_buys/${encodeURIComponent(input.groupBuyId)}/update_bot_stats`;
  const response = await fetch(url, {
    method: "PUT",
    headers: buildHeaders({ contentType: true }),
    body: JSON.stringify({
      order_count: input.orderCount,
      total_amount: input.totalAmount,
      items: input.items,
    }),
  });

  if (!response.ok) {
    const body = await safeReadBody(response);
    return { ok: false, status: response.status, error: body || `HTTP ${response.status}` };
  }

  return { ok: true };
}

function buildHeaders(options: { contentType?: boolean } = {}): Record<string, string> {
  const headers: Record<string, string> = {};
  if (options.contentType) {
    headers["content-type"] = "application/json";
  }

  const bearer = String(process.env.CLOUDAPP_API_BEARER_TOKEN || "").trim();
  if (bearer) {
    headers.authorization = `Bearer ${bearer}`;
  }
  return headers;
}

async function safeReadBody(response: Response): Promise<string> {
  try {
    const text = await response.text();
    return text.trim().slice(0, 500);
  } catch {
    return "";
  }
}

function sumActiveQuantity(orders: ProvisionalOrder[]): number {
  return orders
    .filter((order) => order.status !== "removed")
    .reduce((sum, order) => sum + sanitizeQuantity(order.quantity), 0);
}

function sumActiveItemQuantity(orders: ProvisionalOrder[], itemId: string, singleItemFallback: boolean): number {
  let matched = 0;
  for (const order of orders) {
    if (order.status === "removed") {
      continue;
    }
    if (Array.isArray(order.items) && order.items.length > 0) {
      matched += order.items
        .filter((item) => String(item.group_buy_item_id) === itemId)
        .reduce((sum, item) => sum + sanitizeQuantity(item.quantity), 0);
      continue;
    }
    if (singleItemFallback) {
      matched += sanitizeQuantity(order.quantity);
    }
  }
  return roundMoney(matched);
}

function countActiveOrders(orders: ProvisionalOrder[]): number {
  return orders.filter((order) => order.status !== "removed").length;
}

function buildReservationRequests(
  orders: ProvisionalOrder[],
  groupBuy: GroupBuyLookup,
): Array<{ group_buy_item_id: string; quantity: number }> {
  const itemIds = new Set((groupBuy.group_buy_items || []).map((item) => String(item.id || "").trim()).filter(Boolean));
  const aggregated = new Map<string, number>();
  const singleItemId = groupBuy.group_buy_items.length === 1 ? String(groupBuy.group_buy_items[0]?.id || "").trim() : "";

  for (const order of orders) {
    if (order.status === "removed") {
      continue;
    }
    if (Array.isArray(order.items) && order.items.length > 0) {
      for (const item of order.items) {
        const itemId = String(item.group_buy_item_id || "").trim();
        if (!itemIds.has(itemId)) {
          continue;
        }
        aggregated.set(itemId, roundMoney((aggregated.get(itemId) || 0) + sanitizeQuantity(item.quantity)));
      }
      continue;
    }
    if (singleItemId) {
      aggregated.set(singleItemId, roundMoney((aggregated.get(singleItemId) || 0) + sanitizeQuantity(order.quantity)));
    }
  }

  return [...aggregated.entries()]
    .filter(([, quantity]) => quantity > 0)
    .map(([group_buy_item_id, quantity]) => ({ group_buy_item_id, quantity }));
}

function resolveGroupBuyItemUnitPrice(item: GroupBuyLookup["group_buy_items"][number]): number {
  const direct = toFiniteNumber(item.product_group_price);
  if (direct > 0) {
    return direct;
  }

  const productDirect = toFiniteNumber(item.product?.group_price);
  if (productDirect > 0) {
    return productDirect;
  }

  const variantPrice = Array.isArray(item.product?.product_variants)
    ? item.product.product_variants
        .map((variant) => toFiniteNumber(variant.effective_group_price ?? variant.group_price))
        .find((value) => value > 0) ?? 0
    : 0;
  if (variantPrice > 0) {
    return variantPrice;
  }

  return 0;
}

function toFiniteNumber(value: string | number | undefined): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function sanitizeQuantity(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return 0;
  }
  return Math.round(num * 1000) / 1000;
}

async function markReservationState(ref: ConversationRef, payload: Record<string, unknown>): Promise<void> {
  const record = {
    version: 1,
    updated_at: new Date().toISOString(),
    ...payload,
  };

  await writeConversationFile(ref, RESERVATION_STATE_FILE, record);
  await appendConversationAuditLine(ref, {
    event: "reservation_sync",
    ...payload,
  });
}
