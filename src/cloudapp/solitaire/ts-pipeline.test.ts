import { afterEach, describe, expect, it, vi } from "vitest";
import { maybeParseSnapshotWithTsPipeline } from "./ts-pipeline.js";

describe("maybeParseSnapshotWithTsPipeline", () => {
  afterEach(() => {
    delete process.env.OPENCLAW_SOLITAIRE_TS_PIPELINE_ENABLED;
    delete process.env.OPENCLAW_SOLITAIRE_TS_PIPELINE_USE_LLM;
  });

  it("uses the rules parser when LLM is disabled", async () => {
    process.env.OPENCLAW_SOLITAIRE_TS_PIPELINE_ENABLED = "1";
    process.env.OPENCLAW_SOLITAIRE_TS_PIPELINE_USE_LLM = "0";

    const result = await maybeParseSnapshotWithTsPipeline({
      rawText: "2. Harry 香梨 1",
      seqLines: [{ seqHint: 2, rawLine: "2. Harry 香梨 1", normalizedLine: "2|harry 香梨 1" }],
      groupBuy: {
        id: "gb-1",
        code: "GB1",
        group_buy_items: [
          { id: "gbi-pear", product_name: "玉露香梨" },
          { id: "gbi-radish", product_name: "冰淇淋萝卜" },
        ],
      },
    });

    expect(result).toEqual([
      {
        local_order_id: "sol-ts-2-0",
        seq_hint: 2,
        buyer_name: "Harry",
        buyer_name_normalized: "harry",
        quantity: 1,
        raw_line: "2. Harry 香梨 1",
        normalized_line: "2|harry 香梨 1",
        status: "active",
        match_confidence: "multi_item_keyword",
        items: [{ group_buy_item_id: "gbi-pear", product_name: "玉露香梨", quantity: 1 }],
      },
    ]);
  });

  it("merges LLM results when enabled and rules parsing is weak", async () => {
    process.env.OPENCLAW_SOLITAIRE_TS_PIPELINE_ENABLED = "1";
    process.env.OPENCLAW_SOLITAIRE_TS_PIPELINE_USE_LLM = "1";

    const llmParser = {
      parse: vi.fn(async () => ({
        orders: [
          {
            seq: 2,
            buyer: "Harry",
            items: [{ variant: "1箱", qty: 2, product_code: "P0002" }],
          },
        ],
        skipped: [],
      })),
    };

    const result = await maybeParseSnapshotWithTsPipeline({
      rawText: "2. Harry 2",
      seqLines: [{ seqHint: 2, rawLine: "2. Harry 2", normalizedLine: "2|harry 2" }],
      llmParser,
      groupBuy: {
        id: "gb-1",
        code: "GB1",
        group_buy_items: [
          { id: "gbi-gift", product_name: "沃柑礼盒", product_code: "P0002" },
          { id: "gbi-jiaobai", product_name: "菱白", product_code: "P0003" },
        ],
      },
    });

    expect(llmParser.parse).toHaveBeenCalledTimes(1);
    expect(result).toEqual([
      {
        local_order_id: "sol-ts-llm-2-0",
        seq_hint: 2,
        buyer_name: "Harry",
        buyer_name_normalized: "harry",
        quantity: 2,
        raw_line: "2. Harry 2",
        normalized_line: "2|harry 2",
        status: "active",
        match_confidence: "ts_bare_number_rule",
        items: [
          {
            group_buy_item_id: "gbi-gift",
            product_name: "沃柑礼盒",
            product_code: "P0002",
            variant_name: "1箱",
            quantity: 2,
          },
        ],
      },
    ]);
  });
});
