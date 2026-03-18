import type { GroupBuyLookup, ProvisionalOrderItem } from "./types.js";

export function parseSolitaireLine(rawLine: string, groupBuy?: GroupBuyLookup): {
  buyerName: string;
  quantity: number;
  items: ProvisionalOrderItem[];
  matchConfidence: "unknown" | "single_item_fallback" | "multi_item_keyword";
} {
  const stripped = String(rawLine || "").replace(/^\d+\s*[.、\s]\s*/u, "").trim();
  if (!stripped) {
    return {
      buyerName: "unknown",
      quantity: 1,
      items: [],
      matchConfidence: "unknown",
    };
  }

  const itemEntries = Array.isArray(groupBuy?.group_buy_items) ? groupBuy.group_buy_items : [];
  if (itemEntries.length === 1) {
    const basic = parseBuyerAndQty(stripped);
    const item = itemEntries[0];
    return {
      buyerName: basic.buyerName,
      quantity: basic.quantity,
      items: [
        {
          group_buy_item_id: String(item?.id || "").trim(),
          product_name: String(item?.product_name || item?.product?.name || "unknown"),
          quantity: basic.quantity,
        },
      ].filter((entry) => entry.group_buy_item_id),
      matchConfidence: "single_item_fallback",
    };
  }

  if (itemEntries.length > 1) {
    const parsed = parseMultiItemLine(stripped, itemEntries);
    if (parsed.items.length > 0) {
      return parsed;
    }
  }

  const basic = parseBuyerAndQty(stripped);
  return {
    buyerName: basic.buyerName,
    quantity: basic.quantity,
    items: [],
    matchConfidence: "unknown",
  };
}

function parseMultiItemLine(
  strippedLine: string,
  items: GroupBuyLookup["group_buy_items"],
): {
  buyerName: string;
  quantity: number;
  items: ProvisionalOrderItem[];
  matchConfidence: "multi_item_keyword";
} {
  const itemMap = new Map<string, ProvisionalOrderItem>();
  const haystack = strippedLine;
  let earliestAliasIndex = Number.POSITIVE_INFINITY;

  for (const item of items) {
    const groupBuyItemId = String(item?.id || "").trim();
    if (!groupBuyItemId) {
      continue;
    }
    const productName = String(item?.product_name || item?.product?.name || "").trim();
    const aliases = buildAliases(item);
    let matchedQty = 0;
    const matchedRanges: Array<{ start: number; end: number }> = [];

    for (const alias of aliases) {
      const pattern = new RegExp(`${escapeRegex(alias)}\\s*(\\d+(?:\\.\\d+)?)`, "giu");
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(haystack)) !== null) {
        const start = match.index;
        const end = start + match[0].length;
        if (matchedRanges.some((range) => start < range.end && end > range.start)) {
          continue;
        }
        earliestAliasIndex = Math.min(earliestAliasIndex, match.index);
        matchedQty += sanitizeQuantity(Number(match[1] || "0"));
        matchedRanges.push({ start, end });
      }
    }

    if (matchedQty > 0) {
      itemMap.set(groupBuyItemId, {
        group_buy_item_id: groupBuyItemId,
        product_name: productName || "unknown",
        quantity: matchedQty,
      });
    }
  }

  const parsedItems = [...itemMap.values()];
  if (parsedItems.length === 0) {
    const hinted = detectProductHint(strippedLine, items);
    if (hinted) {
      const bareQty = extractBareQuantityForHint(strippedLine, hinted);
      if (bareQty > 0) {
        parsedItems.push({
          group_buy_item_id: String(hinted.id || "").trim(),
          product_name: String(hinted.product_name || hinted.product?.name || "unknown").trim() || "unknown",
          quantity: bareQty,
        });
        earliestAliasIndex = Math.min(earliestAliasIndex, hinted.matchIndex);
      }
    }
  }

  const buyerName = deriveBuyerName(strippedLine, earliestAliasIndex);
  return {
    buyerName,
    quantity: parsedItems.reduce((sum, item) => sum + item.quantity, 0),
    items: parsedItems,
    matchConfidence: "multi_item_keyword",
  };
}

function buildAliases(item: GroupBuyLookup["group_buy_items"][number]): string[] {
  const candidates = new Set<string>();
  const productName = String(item?.product_name || item?.product?.name || "").trim();
  const rawName = String(item?.product_name || item?.product?.name || "").trim();
  const productCode = String(item?.product_code || item?.product?.code || "").trim();
  if (productName) {
    candidates.add(productName);
    for (const alias of buildProductAliases(rawName, productName)) {
      candidates.add(alias);
    }
  }
  if (productCode) {
    candidates.add(productCode);
  }

  for (const alias of item?.product_aliases || []) {
    const normalized = String(alias || "").trim();
    if (normalized) {
      candidates.add(normalized);
    }
  }
  for (const alias of item?.product?.aliases || []) {
    const normalized = String(alias || "").trim();
    if (normalized) {
      candidates.add(normalized);
    }
  }
  for (const alias of buildCatalogAliases(productName, rawName, productCode)) {
    candidates.add(alias);
  }
  for (const alias of buildBusinessAliasesForProduct(productName)) {
    candidates.add(alias);
  }

  for (const variant of item?.product?.product_variants || []) {
    const variantName = String(variant?.name || "").trim();
    if (!variantName) {
      continue;
    }
    candidates.add(variantName);
    if (productName) {
      candidates.add(`${productName} ${variantName}`);
    }
  }

  return [...candidates].sort((a, b) => b.length - a.length);
}

function buildProductAliases(rawName: string, canonicalName: string): string[] {
  const aliases = new Set<string>();
  const normalizedCanonical = canonicalName.trim();
  const normalizedRaw = rawName.trim();
  if (!normalizedCanonical && !normalizedRaw) {
    return [];
  }

  addAlias(aliases, normalizedCanonical);

  const fullCn = [...`${normalizedRaw}${normalizedCanonical}`]
    .filter((char) => /\p{Script=Han}/u.test(char))
    .join("");
  addAlias(aliases, fullCn);

  const rawTokens = `${normalizedRaw} ${normalizedCanonical}`.match(/[\p{Script=Han}]{2,}/gu) || [];
  for (const token of rawTokens) {
    addAlias(aliases, token);
  }

  for (const len of [2, 3, 4]) {
    if (fullCn.length >= len) {
      addAlias(aliases, fullCn.slice(0, len));
      addAlias(aliases, fullCn.slice(fullCn.length - len));
    }
  }

  const stopWords = new Set([
    "精品",
    "精选",
    "特选",
    "新鲜",
    "现摘",
    "礼盒",
    "礼品",
    "大果",
    "小果",
    "特级",
    "一级",
    "套餐",
    "组合",
    "整箱",
    "散装",
  ]);

  for (const word of stopWords) {
    aliases.delete(word);
  }
  if (normalizedCanonical) {
    aliases.add(normalizedCanonical);
  }

  aliases.delete("");
  return [...aliases];
}

function buildCatalogAliases(canonicalName: string, sourceText: string, productCode: string): string[] {
  const aliases = new Set(buildProductAliases(sourceText, canonicalName));
  const catalogNo = productCode.match(/AUTO(\d{1,4})/u)?.[1];
  if (catalogNo) {
    aliases.add(`${Number(catalogNo)}号`);
    aliases.add(`#${Number(catalogNo)}`);
    aliases.add(`#${Number(catalogNo)}号`);
  }

  const lower = sourceText.toLowerCase();
  if (lower.includes("omega")) {
    aliases.add("omega3");
    aliases.add("omega-3");
    aliases.add("Omega3");
    aliases.add("Omega-3");
  }
  if (sourceText.includes("红壳") || sourceText.includes("红皮")) {
    aliases.add("红壳");
    aliases.add("红皮");
  }
  if (sourceText.includes("白壳") || sourceText.includes("白皮") || sourceText.includes("白色")) {
    aliases.add("白壳");
    aliases.add("白皮");
    aliases.add("白色");
  }
  if (sourceText.includes("鸭蛋")) {
    aliases.add("鸭蛋");
    aliases.add("大号");
    aliases.add("中号");
  }
  if (sourceText.includes("跑山鸡") || sourceText.includes("走地鸡")) {
    aliases.add("跑山鸡");
    aliases.add("走地鸡");
    aliases.add("鸡");
  }
  if (sourceText.includes("海肠")) aliases.add("海肠");
  if (sourceText.includes("蟹肉棒")) aliases.add("蟹肉棒");
  if (sourceText.includes("花蛤")) {
    aliases.add("花蛤");
    aliases.add("花蛤肉");
  }
  if (sourceText.includes("鱼肚")) aliases.add("鱼肚");
  if (sourceText.includes("排骨")) {
    aliases.add("排骨");
    aliases.add("金沙排骨");
  }
  if (sourceText.includes("沙虫")) aliases.add("沙虫");

  return [...aliases].filter(Boolean).sort((a, b) => b.length - a.length);
}

function buildBusinessAliasesForProduct(productName: string): string[] {
  const name = String(productName || "").trim();
  const aliases: string[] = [];
  if (name.includes("礼盒") || name.includes("芦柑")) {
    aliases.push("芦柑", "柑");
  }
  if (name.includes("菱白") || name.includes("茭白")) {
    aliases.push("茭白", "菱白");
  }
  return aliases;
}

function addAlias(aliases: Set<string>, value: string): void {
  const normalized = String(value || "").trim();
  if (normalized.length >= 2) {
    aliases.add(normalized);
  }
}

function detectProductHint(
  strippedLine: string,
  items: GroupBuyLookup["group_buy_items"],
): (GroupBuyLookup["group_buy_items"][number] & { matchIndex: number }) | null {
  const text = strippedLine.trim();
  if (!text) {
    return null;
  }
  const lower = text.toLowerCase();
  let best: (GroupBuyLookup["group_buy_items"][number] & { matchIndex: number }) | null = null;
  let bestLength = 0;

  for (const item of items) {
    for (const keyword of buildAliases(item)) {
      const normalized = String(keyword || "").trim();
      if (!normalized) {
        continue;
      }
      const index = text.indexOf(normalized);
      const lowerIndex = index >= 0 ? index : lower.indexOf(normalized.toLowerCase());
      if (lowerIndex >= 0 && normalized.length > bestLength) {
        bestLength = normalized.length;
        best = { ...item, matchIndex: lowerIndex };
      }
    }
  }

  return best;
}

function extractBareQuantityForHint(
  strippedLine: string,
  item: GroupBuyLookup["group_buy_items"][number],
): number {
  let working = strippedLine;
  for (const keyword of buildAliases(item)) {
    const normalized = String(keyword || "").trim();
    if (!normalized) {
      continue;
    }
    working = working.split(normalized).join("");
  }
  working = working.replace(/[\s:：,，._\-—/]+/gu, "");
  const match = working.match(/(\d+(?:\.\d+)?)/u);
  if (!match) {
    return 0;
  }
  return sanitizeQuantity(Number(match[1] || "0"));
}

function parseBuyerAndQty(strippedLine: string): { buyerName: string; quantity: number } {
  const match = strippedLine.match(/^(.+?)\s+(\d+(?:\.\d+)?)\s*$/u);
  if (!match) {
    return {
      buyerName: strippedLine.trim() || "unknown",
      quantity: 1,
    };
  }
  return {
    buyerName: String(match[1] || "").trim() || "unknown",
    quantity: sanitizeQuantity(Number(match[2] || "1")) || 1,
  };
}

function deriveBuyerName(strippedLine: string, itemStartIndex: number): string {
  if (!Number.isFinite(itemStartIndex) || itemStartIndex <= 0) {
    return strippedLine.split(/\s+/u)[0]?.trim() || "unknown";
  }

  const prefix = strippedLine.slice(0, itemStartIndex).trim();
  if (prefix) {
    return prefix;
  }

  return strippedLine.split(/\s+/u)[0]?.trim() || "unknown";
}

function sanitizeQuantity(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return 0;
  }
  return Math.round(num * 1000) / 1000;
}

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
