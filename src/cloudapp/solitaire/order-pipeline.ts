import { parseSolitaireLine } from "./itemized-parser.js";
import type { GroupBuyLookup, ProvisionalOrder } from "./types.js";

export type ProductVariantSpec = {
  name: string;
  price?: number;
};

export type ProductSpec = {
  group_buy_item_id: string;
  product_code: string;
  name: string;
  aliases: string[];
  variants: ProductVariantSpec[];
};

export type RegexExtraction = {
  groupBuyCode: string;
  rawText: string;
  productSpecs: ProductSpec[];
  seqLines: Array<{
    seqHint: number;
    rawLine: string;
    normalizedLine: string;
  }>;
};

export type ParsedOrder = ProvisionalOrder;

export interface OrderParserStage {
  parseOrders(extraction: RegexExtraction, groupBuy?: GroupBuyLookup): ParsedOrder[];
}

export interface OrderValidatorStage {
  validateOrders(orders: ParsedOrder[], extraction: RegexExtraction): ParsedOrder[];
}

export class RegexExtractor {
  extractSnapshot(
    rawText: string,
    seqLines: Array<{ seqHint: number; rawLine: string; normalizedLine: string }>,
    groupBuy?: GroupBuyLookup,
  ): RegexExtraction {
    return {
      groupBuyCode: String(groupBuy?.code || "").trim(),
      rawText: String(rawText || ""),
      productSpecs: buildProductSpecsFromGroupBuy(groupBuy),
      seqLines,
    };
  }
}

export class DeterministicOrderParser implements OrderParserStage {
  parseOrders(extraction: RegexExtraction, groupBuy?: GroupBuyLookup): ParsedOrder[] {
    const conversationSeed = `${extraction.groupBuyCode || "unknown"}|${extraction.rawText}`;
    return extraction.seqLines.map((line) => {
      const parsed = parseSolitaireLine(line.rawLine, groupBuy);
      const localOrderId = buildLocalOrderId(conversationSeed, line.normalizedLine);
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
    });
  }
}

export class PassThroughValidator implements OrderValidatorStage {
  validateOrders(orders: ParsedOrder[]): ParsedOrder[] {
    return orders;
  }
}

export class SolitaireOrderPipeline {
  constructor(
    private readonly extractor: RegexExtractor = new RegexExtractor(),
    private readonly parser: OrderParserStage = new DeterministicOrderParser(),
    private readonly validator: OrderValidatorStage = new PassThroughValidator(),
  ) {}

  parseSnapshot(args: {
    rawText: string;
    seqLines: Array<{ seqHint: number; rawLine: string; normalizedLine: string }>;
    groupBuy?: GroupBuyLookup;
  }): { extraction: RegexExtraction; orders: ParsedOrder[] } {
    const extraction = this.extractor.extractSnapshot(args.rawText, args.seqLines, args.groupBuy);
    const parsed = this.parser.parseOrders(extraction, args.groupBuy);
    const validated = this.validator.validateOrders(parsed, extraction);
    return { extraction, orders: validated };
  }
}

export function buildProductAliases(rawName: string, canonicalName: string): string[] {
  const aliases = new Set<string>();
  const add = (value: string) => {
    const candidate = String(value || "").trim();
    if (candidate.length >= 2) {
      aliases.add(candidate);
    }
  };

  const joinedChinese = [...String(rawName || "")]
    .filter((char) => /\p{Script=Han}/u.test(char))
    .join("");

  add(canonicalName);
  add(joinedChinese);

  for (const token of String(rawName || "").match(/[\p{Script=Han}]{2,}/gu) || []) {
    add(token);
  }

  for (const len of [2, 3, 4]) {
    if (joinedChinese.length >= len) {
      add(joinedChinese.slice(0, len));
      add(joinedChinese.slice(joinedChinese.length - len));
    }
  }

  for (const alias of buildBusinessAliases(canonicalName, rawName)) {
    add(alias);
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

  return [...aliases].filter((alias) => !stopWords.has(alias)).sort((a, b) => b.length - a.length);
}

export function buildProductSpecsFromGroupBuy(groupBuy?: GroupBuyLookup): ProductSpec[] {
  return (groupBuy?.group_buy_items || [])
    .map((item) => {
      const groupBuyItemId = String(item?.id || "").trim();
      if (!groupBuyItemId) {
        return null;
      }
      const productName = String(item?.product_name || item?.product?.name || "").trim();
      const productCode = String(item?.product_code || item?.product?.code || groupBuyItemId).trim();
      const explicitAliases = [
        ...(item?.product_aliases || []),
        ...((item?.product?.aliases || []) as string[]),
      ].map((alias) => String(alias || "").trim());
      const aliases = new Set<string>([
        ...buildProductAliases(productName || productCode, productName || productCode),
        ...explicitAliases.filter(Boolean),
      ]);
      const variants = (item?.product?.product_variants || []).map((variant) => ({
        name: String(variant?.name || "").trim(),
        price: toNumber(variant?.effective_group_price ?? variant?.group_price),
      }));
      return {
        group_buy_item_id: groupBuyItemId,
        product_code: productCode,
        name: productName || productCode,
        aliases: [...aliases].sort((a, b) => b.length - a.length),
        variants: variants.filter((variant) => variant.name),
      } satisfies ProductSpec;
    })
    .filter((item): item is ProductSpec => Boolean(item));
}

function buildBusinessAliases(canonicalName: string, rawName: string): string[] {
  const haystack = `${canonicalName} ${rawName}`.trim();
  const aliases = new Set<string>();
  if (/礼盒|芦柑/u.test(haystack)) {
    aliases.add("芦柑");
    aliases.add("柑");
  }
  if (/菱白|茭白/u.test(haystack)) {
    aliases.add("茭白");
    aliases.add("菱白");
  }
  if (/花蛤/u.test(haystack)) {
    aliases.add("花蛤");
    aliases.add("花蛤肉");
  }
  if (/跑山鸡|走地鸡/u.test(haystack)) {
    aliases.add("跑山鸡");
    aliases.add("走地鸡");
    aliases.add("鸡");
  }
  if (/排骨/u.test(haystack)) {
    aliases.add("排骨");
  }
  if (/香梨/u.test(haystack)) {
    aliases.add("梨");
  }
  if (/萝卜/u.test(haystack)) {
    aliases.add("冰萝卜");
    aliases.add("萝卜");
  }
  return [...aliases];
}

function buildLocalOrderId(seed: string, normalizedLine: string): string {
  let hash = 0;
  const input = `${seed}|${normalizedLine}`;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return `sol-${hash.toString(16).padStart(8, "0")}`;
}

function toNumber(value: unknown): number | undefined {
  const num = Number(value);
  return Number.isFinite(num) ? num : undefined;
}
