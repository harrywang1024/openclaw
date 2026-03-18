import { parseSolitaireLine } from "./itemized-parser.js";
import { SolitaireLlmParser, type LlmParseResult } from "./llm-parser.js";
import type { ConfirmedContextOrder, LlmExtraction, LlmProductSpec, LlmVariantSpec } from "./llm-prompt.js";
import { applyTsPostValidation } from "./post-validator.js";
import type { GroupBuyLookup, ProvisionalOrder } from "./types.js";
import type { SeqLine } from "./reconcile.js";

export async function maybeParseSnapshotWithTsPipeline(args: {
  rawText: string;
  seqLines: SeqLine[];
  groupBuy?: GroupBuyLookup;
  confirmedContext?: ConfirmedContextOrder[];
  llmParser?: Pick<SolitaireLlmParser, "parse">;
}): Promise<ProvisionalOrder[] | null> {
  if (process.env.OPENCLAW_SOLITAIRE_TS_PIPELINE_ENABLED !== "1") {
    return null;
  }
  if (!args.groupBuy || args.seqLines.length === 0) {
    return null;
  }

  const rulesOrders = mapSeqLinesWithRules(args.seqLines, args.groupBuy);
  const shouldUseLlm =
    process.env.OPENCLAW_SOLITAIRE_TS_PIPELINE_USE_LLM !== "0" &&
    rulesOrders.some((order) => !order.items?.length || order.match_confidence === "unknown");
  if (!shouldUseLlm) {
    return applyTsPostValidation(rulesOrders, args.groupBuy);
  }

  const parser = args.llmParser || new SolitaireLlmParser();
  const llmResult = await parser.parse(buildExtraction(args.rawText, args.groupBuy), args.confirmedContext);
  const llmOrders = mapLlmResultToProvisionalOrders(llmResult, args.seqLines, args.groupBuy);
  if (llmOrders.length === 0) {
    return applyTsPostValidation(rulesOrders, args.groupBuy);
  }

  const bySeq = new Map<number, ProvisionalOrder>(rulesOrders.map((order) => [order.seq_hint, order]));
  for (const order of llmOrders) {
    bySeq.set(order.seq_hint, order);
  }
  return applyTsPostValidation(
    [...bySeq.values()].sort((a, b) => a.seq_hint - b.seq_hint),
    args.groupBuy,
  );
}

function mapSeqLinesWithRules(seqLines: SeqLine[], groupBuy: GroupBuyLookup): ProvisionalOrder[] {
  return seqLines.map((line, index) => {
    const parsed = parseSolitaireLine(line.rawLine, groupBuy);
    return {
      local_order_id: `sol-ts-${line.seqHint}-${index}`,
      seq_hint: line.seqHint,
      buyer_name: parsed.buyerName,
      buyer_name_normalized: parsed.buyerName.toLowerCase(),
      quantity: parsed.quantity,
      raw_line: line.rawLine,
      normalized_line: line.normalizedLine,
      status: "active",
      match_confidence: parsed.matchConfidence,
      items: parsed.items,
    } satisfies ProvisionalOrder;
  });
}

function buildExtraction(rawText: string, groupBuy: GroupBuyLookup): LlmExtraction {
  return {
    singleProduct: groupBuy.group_buy_items.length === 1,
    solitaireText: rawText,
    products: groupBuy.group_buy_items.map((item) => ({
      code: String(item.product_code || item.product?.code || item.id || "").trim(),
      name: String(item.product_name || item.product?.name || "unknown").trim(),
      aliases: normalizeAliases(item),
      variants: (item.product?.product_variants || []).map(
        (variant): LlmVariantSpec => ({
          name: String(variant?.name || "").trim(),
          price: sanitizeQty(variant?.effective_group_price ?? variant?.group_price),
        }),
      ),
    })) satisfies LlmProductSpec[],
  };
}

function normalizeAliases(item: GroupBuyLookup["group_buy_items"][number]): string[] {
  const aliases = new Set<string>();
  for (const candidate of [...(item.product_aliases || []), ...(item.product?.aliases || [])]) {
    const alias = String(candidate || "").trim();
    if (alias) {
      aliases.add(alias);
    }
  }
  return [...aliases];
}

function mapLlmResultToProvisionalOrders(
  llmResult: LlmParseResult,
  seqLines: SeqLine[],
  groupBuy: GroupBuyLookup,
): ProvisionalOrder[] {
  const orders = Array.isArray(llmResult.orders) ? llmResult.orders : [];
  const mapped: Array<ProvisionalOrder | null> = orders
    .map((order, index) => {
      const seqHint = Number(order.seq || seqLines[index]?.seqHint || 0);
      if (!Number.isFinite(seqHint) || seqHint <= 0) {
        return null;
      }
      const seqLine = seqLines.find((line) => line.seqHint === seqHint);
      const items = (order.items || [])
        .map((item) => {
          const productCode = String(item.product_code || "").trim();
          const matched = groupBuy.group_buy_items.find((candidate) => {
            const candidateCode = String(candidate.product_code || candidate.product?.code || "").trim();
            return candidateCode && candidateCode === productCode;
          });
          if (!matched) {
            return null;
          }
          return {
            group_buy_item_id: String(matched.id || "").trim(),
            product_name: String(matched.product_name || matched.product?.name || productCode).trim(),
            product_code: productCode || undefined,
            variant_name: String(item.variant || "").trim() || undefined,
            quantity: sanitizeQty(item.qty),
          };
        })
        .filter((item): item is NonNullable<typeof item> => Boolean(item));

      const totalQuantity = items.reduce((sum, item) => sum + item.quantity, 0);
      return {
        local_order_id: `sol-ts-llm-${seqHint}-${index}`,
        seq_hint: seqHint,
        buyer_name: String(order.buyer || "unknown").trim() || "unknown",
        buyer_name_normalized: String(order.buyer || "unknown").trim().toLowerCase() || "unknown",
        quantity: totalQuantity || 1,
        raw_line: seqLine?.rawLine || "",
        normalized_line: seqLine?.normalizedLine || "",
        status: "active",
        match_confidence: "ts_llm_pipeline",
        items,
      } satisfies ProvisionalOrder;
    });
  return mapped.filter((order): order is ProvisionalOrder => order !== null);
}

function sanitizeQty(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return 0;
  }
  return Math.round(num * 1000) / 1000;
}
