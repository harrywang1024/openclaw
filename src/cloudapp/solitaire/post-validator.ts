import type { GroupBuyLookup, ProvisionalOrder, ProvisionalOrderItem } from "./types.js";

export function applyTsPostValidation(
  orders: ProvisionalOrder[],
  groupBuy?: GroupBuyLookup,
): ProvisionalOrder[] {
  if (!groupBuy?.group_buy_items?.length) {
    return orders;
  }

  const bySeq = new Map<number, ProvisionalOrder>();
  const result = orders
    .map((order) => ({ ...order, items: [...(order.items || [])] }))
    .sort((a, b) => a.seq_hint - b.seq_hint);

  for (const order of result) {
    applyFloorReference(order, bySeq, groupBuy);
    applyHalfRule(order, groupBuy);
    applyPinRule(order, bySeq, groupBuy);
    applyAbGroupRule(order, groupBuy);
    applyVariantUnitRule(order, groupBuy);
    applySubUnitRule(order, groupBuy);
    applyBareNumberRule(order, groupBuy);
    order.quantity = (order.items || []).reduce((sum, item) => sum + Number(item.quantity || 0), 0) || order.quantity;
    bySeq.set(order.seq_hint, order);
  }

  return result;
}

function applyFloorReference(
  order: ProvisionalOrder,
  bySeq: Map<number, ProvisionalOrder>,
  groupBuy: GroupBuyLookup,
): void {
  if (order.items?.length) {
    return;
  }
  const content = stripPrefix(order);
  const upperMatch = content.match(/^(?:楼上|跟楼上一样)/u);
  const seqMatch = content.match(/^(?:跟|同)?\s*(\d+)楼(?:一样|拼)?/u);
  let referenced: ProvisionalOrder | undefined;
  if (upperMatch) {
    referenced = [...bySeq.values()].reverse().find((candidate) => (candidate.items || []).length > 0);
  } else if (seqMatch) {
    referenced = bySeq.get(Number(seqMatch[1]));
  }
  if (!referenced?.items?.length) {
    return;
  }

  order.items = referenced.items.map((item) => ({ ...item }));
  order.quantity = referenced.quantity;
  order.match_confidence = "ts_floor_reference";

  if (!order.items.some((item) => item.variant_name)) {
    const firstItem = order.items[0];
    const matched = groupBuy.group_buy_items.find((candidate) => candidate.id === firstItem?.group_buy_item_id);
    const defaultVariant = getDefaultFullVariant(matched);
    if (defaultVariant) {
      order.items[0] = { ...firstItem, variant_name: defaultVariant };
    }
  }
}

function applyHalfRule(order: ProvisionalOrder, groupBuy: GroupBuyLookup): void {
  const content = stripPrefix(order);
  if (!/(?:^|\s)半(?:$|\s)/u.test(content)) {
    return;
  }
  const target = detectHintedItem(order, groupBuy) || firstGroupBuyItem(groupBuy);
  if (!target) {
    return;
  }
  const halfVariant = getHalfVariant(target);
  const defaultVariant = getDefaultFullVariant(target);
  if (!halfVariant && !defaultVariant) {
    return;
  }

  const quantity = halfVariant ? 1 : 0.5;
  order.items = [
    {
      group_buy_item_id: String(target.id || "").trim(),
      product_name: String(target.product_name || target.product?.name || "unknown").trim(),
      product_code: String(target.product_code || target.product?.code || "").trim() || undefined,
      variant_name: halfVariant || defaultVariant || undefined,
      quantity,
    },
  ];
  order.quantity = quantity;
  order.match_confidence = "ts_half_rule";
}

function applyPinRule(
  order: ProvisionalOrder,
  bySeq: Map<number, ProvisionalOrder>,
  groupBuy: GroupBuyLookup,
): void {
  const content = stripPrefix(order);
  const pinFloorMatch = content.match(/(?:跟|与)?\s*(\d+)楼拼/u);
  const pinSignal = /(?:^|\s)(?:拼\d*|跟楼上拼|楼上拼|跟\d+楼拼|与\d+楼拼|\d+楼拼)/u.test(content);
  if (!pinSignal && !order.is_pin) {
    return;
  }

  let target =
    (pinFloorMatch ? bySeq.get(Number(pinFloorMatch[1])) : undefined)?.items?.[0] &&
    groupBuy.group_buy_items.find(
      (candidate) => candidate.id === bySeq.get(Number(pinFloorMatch?.[1]))?.items?.[0]?.group_buy_item_id,
    );
  target = target || detectHintedItem(order, groupBuy) || firstGroupBuyItem(groupBuy);
  if (!target) {
    return;
  }

  const defaultVariant = getDefaultFullVariant(target);
  order.is_pin = true;
  order.items = [
    {
      group_buy_item_id: String(target.id || "").trim(),
      product_name: String(target.product_name || target.product?.name || "unknown").trim(),
      product_code: String(target.product_code || target.product?.code || "").trim() || undefined,
      variant_name: defaultVariant || undefined,
      quantity: 0.5,
    },
  ];
  order.quantity = 0.5;
  order.match_confidence = "ts_pin_rule";
}

function applyAbGroupRule(order: ProvisionalOrder, groupBuy: GroupBuyLookup): void {
  const content = stripPrefix(order);
  const match = content.match(/^(?:.*?\s)?([ab])\s*[+＋]?\s*(\d+)\s*$/iu);
  if (!match) {
    return;
  }

  const groupLetter = String(match[1] || "").toUpperCase();
  const qty = Number(match[2] || 0);
  if (!Number.isFinite(qty) || qty <= 0) {
    return;
  }

  const target = detectHintedItem(order, groupBuy) || firstGroupBuyItem(groupBuy);
  if (!target) {
    return;
  }
  const targetVariant = (target.product?.product_variants || [])
    .map((variant) => String(variant?.name || "").trim())
    .find((name) => new RegExp(`^${groupLetter}\\s*组`, "iu").test(name));
  if (!targetVariant) {
    return;
  }

  order.items = [makeItem(target, qty, targetVariant)];
  order.quantity = qty;
  order.match_confidence = "ts_ab_group_rule";
}

function applyVariantUnitRule(order: ProvisionalOrder, groupBuy: GroupBuyLookup): void {
  const content = stripPrefix(order);
  const candidates = [
    resolveOrderItemTarget(order, groupBuy),
    detectHintedItem(order, groupBuy),
    ...groupBuy.group_buy_items,
  ].filter((item, index, all): item is GroupBuyLookup["group_buy_items"][number] => Boolean(item) && all.indexOf(item) === index);

  for (const target of candidates) {
    const variantNames = (target.product?.product_variants || [])
      .map((variant) => String(variant?.name || "").trim())
      .filter(Boolean);
    const variantUnits = new Set<string>();
    for (const name of variantNames) {
      const baseName = name.split("(")[0]?.split("（")[0]?.trim() || "";
      const unitMatch = baseName.match(/^(?:\d+|半)(.+)$/u);
      if (unitMatch?.[1]) {
        variantUnits.add(unitMatch[1]);
      }
    }

    let stripped = content;
    for (const keyword of collectKeywords(target)) {
      if (stripped.startsWith(keyword)) {
        stripped = stripped.slice(keyword.length).trim();
      }
    }

    for (const unit of variantUnits) {
      const match = stripped.match(new RegExp(`^(\\d+)\\s*${escapeRegex(unit)}$`, "u"));
      if (!match) {
        continue;
      }
      const qty = Number(match[1] || 0);
      if (!Number.isFinite(qty) || qty <= 0) {
        return;
      }
      const baseVariant = variantNames.find((name) => name === `1${unit}`) || getDefaultFullVariant(target);
      order.items = [makeItem(target, qty, baseVariant)];
      order.quantity = qty;
      order.match_confidence = "ts_variant_unit_rule";
      return;
    }
  }
}

function applySubUnitRule(order: ProvisionalOrder, groupBuy: GroupBuyLookup): void {
  const content = stripPrefix(order);
  const target = detectHintedItem(order, groupBuy) || resolveOrderItemTarget(order, groupBuy);
  if (!target) {
    return;
  }

  const variants = (target.product?.product_variants || [])
    .map((variant) => ({
      name: String(variant?.name || "").trim(),
      subQty: Number(variant?.sub_qty || 0),
      unit: String(variant?.unit || "").trim(),
      price: Number(variant?.effective_group_price ?? variant?.group_price ?? 0),
    }))
    .filter((variant) => variant.name && variant.subQty > 0 && variant.unit);
  if (!variants.length) {
    return;
  }

  const subUnitType = variants[0]?.unit || "";
  let stripped = content;
  for (const keyword of collectKeywords(target)) {
    if (stripped.startsWith(keyword)) {
      stripped = stripped.slice(keyword.length).trim();
    }
  }
  const match = stripped.match(new RegExp(`^(\\d+)\\s*${escapeRegex(subUnitType)}$`, "u"));
  if (!match) {
    return;
  }

  const targetQty = Number(match[1] || 0);
  if (!Number.isFinite(targetQty) || targetQty <= 0) {
    return;
  }

  const split = optimalSubUnitSplit(targetQty, variants);
  if (!split) {
    return;
  }

  order.items = split.map((entry) => makeItem(target, entry.qty, entry.variant));
  order.quantity = order.items.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
  order.match_confidence = "ts_subunit_rule";
}

function applyBareNumberRule(order: ProvisionalOrder, groupBuy: GroupBuyLookup): void {
  const content = stripPrefix(order);
  const target = detectHintedItem(order, groupBuy) || resolveOrderItemTarget(order, groupBuy) || firstGroupBuyItem(groupBuy);
  if (!target) {
    return;
  }

  let stripped = content;
  for (const keyword of collectKeywords(target)) {
    if (stripped.startsWith(keyword)) {
      stripped = stripped.slice(keyword.length).trim();
    }
  }
  const match = stripped.match(/^(\d+)\s*$/u);
  if (!match) {
    return;
  }

  const qty = Number(match[1] || 0);
  if (!Number.isFinite(qty) || qty <= 0) {
    return;
  }
  const defaultVariant = getDefaultFullVariant(target);
  order.items = [makeItem(target, qty, defaultVariant)];
  order.quantity = qty;
  order.match_confidence = "ts_bare_number_rule";
}

function detectHintedItem(
  order: ProvisionalOrder,
  groupBuy: GroupBuyLookup,
): GroupBuyLookup["group_buy_items"][number] | undefined {
  const content = stripPrefix(order);
  const lower = content.toLowerCase();
  let best: GroupBuyLookup["group_buy_items"][number] | undefined;
  let bestLen = 0;
  for (const item of groupBuy.group_buy_items) {
    const keywords = [
      item.product_code,
      item.product_name,
      item.product?.code,
      item.product?.name,
      ...(item.product_aliases || []),
      ...(item.product?.aliases || []),
    ]
      .map((value) => String(value || "").trim())
      .filter(Boolean);
    for (const keyword of keywords) {
      if ((content.includes(keyword) || lower.includes(keyword.toLowerCase())) && keyword.length > bestLen) {
        best = item;
        bestLen = keyword.length;
      }
    }
  }
  return best;
}

function resolveOrderItemTarget(
  order: ProvisionalOrder,
  groupBuy: GroupBuyLookup,
): GroupBuyLookup["group_buy_items"][number] | undefined {
  const id = order.items?.[0]?.group_buy_item_id;
  if (!id) {
    return undefined;
  }
  return groupBuy.group_buy_items.find((candidate) => candidate.id === id);
}

function stripPrefix(order: ProvisionalOrder): string {
  let content = String(order.raw_line || "").trim();
  content = content.replace(/^\d+\s*[.、\s]\s*/u, "").trim();
  if (order.buyer_name && content.startsWith(order.buyer_name)) {
    content = content.slice(order.buyer_name.length).trim();
  }
  return content;
}

function getDefaultFullVariant(item?: GroupBuyLookup["group_buy_items"][number]): string {
  const variants = item?.product?.product_variants || [];
  for (const variant of variants) {
    const name = String(variant?.name || "").trim();
    if (/^1/u.test(name)) {
      return name;
    }
  }
  return String(variants[0]?.name || "1箱").trim() || "1箱";
}

function getHalfVariant(item?: GroupBuyLookup["group_buy_items"][number]): string {
  const variants = item?.product?.product_variants || [];
  for (const variant of variants) {
    const name = String(variant?.name || "").trim();
    if (name.startsWith("半")) {
      return name;
    }
  }
  return "";
}

function firstGroupBuyItem(groupBuy: GroupBuyLookup): GroupBuyLookup["group_buy_items"][number] | undefined {
  return groupBuy.group_buy_items[0];
}

function makeItem(
  item: GroupBuyLookup["group_buy_items"][number],
  quantity: number,
  variantName?: string,
): ProvisionalOrderItem {
  return {
    group_buy_item_id: String(item.id || "").trim(),
    product_name: String(item.product_name || item.product?.name || "unknown").trim(),
    product_code: String(item.product_code || item.product?.code || "").trim() || undefined,
    variant_name: variantName || undefined,
    quantity,
  };
}

function collectKeywords(item: GroupBuyLookup["group_buy_items"][number]): string[] {
  const keywords = [
    item.product_code,
    item.product_name,
    item.product?.code,
    item.product?.name,
    ...(item.product_aliases || []),
    ...(item.product?.aliases || []),
    ...buildBusinessAliases(String(item.product_name || item.product?.name || "")),
  ]
    .map((value) => String(value || "").trim())
    .filter(Boolean);
  return [...new Set(keywords)].sort((a, b) => b.length - a.length);
}

function buildBusinessAliases(productName: string): string[] {
  const name = String(productName || "").trim();
  const aliases: string[] = [];
  if (name.includes("礼盒") || name.includes("芦柑")) aliases.push("芦柑", "柑");
  if (name.includes("菱白") || name.includes("茭白")) aliases.push("茭白", "菱白");
  if (name.includes("排骨")) aliases.push("排骨", "金沙排骨");
  if (name.includes("花蛤")) aliases.push("花蛤", "花蛤肉");
  if (name.includes("跑山鸡") || name.includes("走地鸡")) aliases.push("跑山鸡", "走地鸡", "鸡");
  return aliases;
}

function escapeRegex(input: string): string {
  return String(input || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function optimalSubUnitSplit(
  targetQty: number,
  variants: Array<{ name: string; subQty: number; unit: string; price: number }>,
): Array<{ variant: string; qty: number }> | null {
  const sorted = [...variants].sort((a, b) => (a.price / a.subQty || 0) - (b.price / b.subQty || 0));
  let bestCost = Number.POSITIVE_INFINITY;
  let best: Array<{ variant: string; qty: number }> | null = null;

  function search(
    index: number,
    remaining: number,
    acc: Array<{ variant: string; qty: number }>,
    cost: number,
  ): void {
    if (remaining === 0) {
      if (cost < bestCost) {
        bestCost = cost;
        best = acc.map((entry) => ({ ...entry }));
      }
      return;
    }
    if (remaining < 0 || index >= sorted.length || cost >= bestCost) {
      return;
    }
    const current = sorted[index];
    const maxQty = Math.floor(remaining / current.subQty);
    for (let qty = maxQty; qty >= 0; qty -= 1) {
      if (qty > 0) {
        acc.push({ variant: current.name, qty });
      }
      search(index + 1, remaining - qty * current.subQty, acc, cost + qty * current.price);
      if (qty > 0) {
        acc.pop();
      }
    }
  }

  search(0, targetQty, [], 0);
  return best;
}
