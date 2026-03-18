import { describe, expect, it } from "vitest";
import { buildCutoffOrders } from "./cutoff-sync.js";

describe("buildCutoffOrders", () => {
  it("keeps explicit itemized requests for multi-item provisional orders", () => {
    const result = buildCutoffOrders(
      [
        {
          local_order_id: "sol-8",
          seq_hint: 8,
          buyer_name: "Wang",
          buyer_name_normalized: "wang",
          quantity: 5,
          raw_line: "8. Wang 黑鱼片 3 苹果 2",
          normalized_line: "8|wang 黑鱼片 3 苹果 2",
          status: "active",
          match_confidence: "multi_item_keyword",
          items: [
            { group_buy_item_id: "gbi-fish", product_name: "黑鱼片", quantity: 3 },
            { group_buy_item_id: "gbi-apple", product_name: "苹果", quantity: 2 },
          ],
        },
      ],
      {
        id: "gb-1",
        code: "GB1",
        group_buy_items: [
          { id: "gbi-fish", product_name: "黑鱼片" },
          { id: "gbi-apple", product_name: "苹果" },
        ],
      },
    );

    expect(result).toEqual([
      {
        localOrderId: "sol-8",
        seqHint: 8,
        buyerName: "Wang",
        rawLine: "8. Wang 黑鱼片 3 苹果 2",
        items: [
          { itemId: "gbi-fish", productName: "黑鱼片", requestedQty: 3 },
          { itemId: "gbi-apple", productName: "苹果", requestedQty: 2 },
        ],
      },
    ]);
  });

  it("falls back to single-item requested quantity for legacy orders", () => {
    const result = buildCutoffOrders(
      [
        {
          local_order_id: "sol-2",
          seq_hint: 2,
          buyer_name: "Harry",
          buyer_name_normalized: "harry",
          quantity: 1,
          raw_line: "2. Harry 1",
          normalized_line: "2|harry 1",
          status: "active",
          match_confidence: "single_item_fallback",
        },
      ],
      {
        id: "gb-1",
        code: "GB1",
        group_buy_items: [{ id: "gbi-fish", product_name: "黑鱼片" }],
      },
    );

    expect(result).toEqual([
      {
        localOrderId: "sol-2",
        seqHint: 2,
        buyerName: "Harry",
        rawLine: "2. Harry 1",
        items: [{ itemId: "gbi-fish", productName: "黑鱼片", requestedQty: 1 }],
      },
    ]);
  });
});
