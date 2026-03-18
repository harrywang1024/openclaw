import { describe, expect, it } from "vitest";
import { applyTsPostValidation } from "./post-validator.js";
import type { GroupBuyLookup, ProvisionalOrder } from "./types.js";

const groupBuy: GroupBuyLookup = {
  id: "gb-1",
  code: "GB1",
  group_buy_items: [
    {
      id: "gbi-fish",
      product_name: "黑鱼片",
      product_code: "P0001",
      product: {
        code: "P0001",
        name: "黑鱼片",
        product_variants: [
          { name: "1箱", sub_qty: 4, unit: "盒", group_price: 17.99 },
          { name: "半箱", sub_qty: 2, unit: "盒", group_price: 9.9 },
        ],
      },
    },
    {
      id: "gbi-pear",
      product_name: "沃柑礼盒",
      product_code: "P0002",
      product: {
        code: "P0002",
        name: "沃柑礼盒",
        aliases: ["芦柑", "柑"],
        product_variants: [{ name: "1箱" }, { name: "A组-3袋9黑9养" }, { name: "B组-3袋9红9养" }],
      },
    },
    {
      id: "gbi-ribs",
      product_name: "金沙排骨",
      product_code: "P0003",
      product: {
        code: "P0003",
        name: "金沙排骨",
        product_variants: [{ name: "1份" }, { name: "半份" }],
      },
    },
  ],
};

describe("applyTsPostValidation", () => {
  it("copies items for floor references", () => {
    const orders: ProvisionalOrder[] = [
      {
        local_order_id: "1",
        seq_hint: 2,
        buyer_name: "Amy",
        buyer_name_normalized: "amy",
        quantity: 1,
        raw_line: "2. Amy 黑鱼片 1",
        normalized_line: "2|amy 黑鱼片 1",
        status: "active",
        match_confidence: "multi_item_keyword",
        items: [{ group_buy_item_id: "gbi-fish", product_name: "黑鱼片", quantity: 1, variant_name: "1箱" }],
      },
      {
        local_order_id: "2",
        seq_hint: 3,
        buyer_name: "Bob",
        buyer_name_normalized: "bob",
        quantity: 1,
        raw_line: "3. Bob 跟2楼一样",
        normalized_line: "3|bob 跟2楼一样",
        status: "active",
        match_confidence: "unknown",
        items: [],
      },
    ];

    const result = applyTsPostValidation(orders, groupBuy);
    expect(result[1]?.items).toEqual([
      { group_buy_item_id: "gbi-fish", product_name: "黑鱼片", product_code: "P0001", quantity: 1, variant_name: "1箱" },
    ]);
    expect(result[1]?.match_confidence).toBe("ts_floor_reference");
  });

  it("normalizes half orders to half variant or half quantity", () => {
    const orders: ProvisionalOrder[] = [
      {
        local_order_id: "1",
        seq_hint: 4,
        buyer_name: "Cici",
        buyer_name_normalized: "cici",
        quantity: 1,
        raw_line: "4. Cici 黑鱼片 半",
        normalized_line: "4|cici 黑鱼片 半",
        status: "active",
        match_confidence: "unknown",
        items: [],
      },
    ];

    const result = applyTsPostValidation(orders, groupBuy);
    expect(result[0]?.items).toEqual([
      {
        group_buy_item_id: "gbi-fish",
        product_name: "黑鱼片",
        product_code: "P0001",
        variant_name: "半箱",
        quantity: 1,
      },
    ]);
    expect(result[0]?.match_confidence).toBe("ts_half_rule");
  });

  it("normalizes pin orders to default full variant and qty 0.5", () => {
    const orders: ProvisionalOrder[] = [
      {
        local_order_id: "1",
        seq_hint: 5,
        buyer_name: "Didi",
        buyer_name_normalized: "didi",
        quantity: 1,
        raw_line: "5. Didi 柑 拼",
        normalized_line: "5|didi 柑 拼",
        status: "active",
        match_confidence: "unknown",
        items: [],
      },
    ];

    const result = applyTsPostValidation(orders, groupBuy);
    expect(result[0]?.is_pin).toBe(true);
    expect(result[0]?.quantity).toBe(0.5);
    expect(result[0]?.items).toEqual([
      {
        group_buy_item_id: "gbi-pear",
        product_name: "沃柑礼盒",
        product_code: "P0002",
        variant_name: "1箱",
        quantity: 0.5,
      },
    ]);
    expect(result[0]?.match_confidence).toBe("ts_pin_rule");
  });

  it("normalizes AB group shorthand to the matching variant", () => {
    const orders: ProvisionalOrder[] = [
      {
        local_order_id: "1",
        seq_hint: 6,
        buyer_name: "Eve",
        buyer_name_normalized: "eve",
        quantity: 1,
        raw_line: "6. Eve 柑 A2",
        normalized_line: "6|eve 柑 a2",
        status: "active",
        match_confidence: "unknown",
        items: [],
      },
    ];

    const result = applyTsPostValidation(orders, groupBuy);
    expect(result[0]?.items).toEqual([
      {
        group_buy_item_id: "gbi-pear",
        product_name: "沃柑礼盒",
        product_code: "P0002",
        variant_name: "A组-3袋9黑9养",
        quantity: 2,
      },
    ]);
    expect(result[0]?.match_confidence).toBe("ts_ab_group_rule");
  });

  it("normalizes variant-unit quantities like 40份 to default full variant", () => {
    const orders: ProvisionalOrder[] = [
      {
        local_order_id: "1",
        seq_hint: 7,
        buyer_name: "Fay",
        buyer_name_normalized: "fay",
        quantity: 1,
        raw_line: "7. Fay 排骨 40份",
        normalized_line: "7|fay 排骨 40份",
        status: "active",
        match_confidence: "unknown",
        items: [],
      },
    ];

    const result = applyTsPostValidation(orders, groupBuy);
    expect(result[0]?.items).toEqual([
      {
        group_buy_item_id: "gbi-ribs",
        product_name: "金沙排骨",
        product_code: "P0003",
        variant_name: "1份",
        quantity: 40,
      },
    ]);
    expect(result[0]?.match_confidence).toBe("ts_variant_unit_rule");
  });

  it("normalizes bare numbers to the default full variant", () => {
    const orders: ProvisionalOrder[] = [
      {
        local_order_id: "1",
        seq_hint: 8,
        buyer_name: "Gigi",
        buyer_name_normalized: "gigi",
        quantity: 1,
        raw_line: "8. Gigi 柑 55",
        normalized_line: "8|gigi 柑 55",
        status: "active",
        match_confidence: "unknown",
        items: [],
      },
    ];

    const result = applyTsPostValidation(orders, groupBuy);
    expect(result[0]?.items).toEqual([
      {
        group_buy_item_id: "gbi-pear",
        product_name: "沃柑礼盒",
        product_code: "P0002",
        variant_name: "1箱",
        quantity: 55,
      },
    ]);
    expect(result[0]?.match_confidence).toBe("ts_bare_number_rule");
  });

  it("splits sub-unit quantities to the cheapest exact variant combination", () => {
    const orders: ProvisionalOrder[] = [
      {
        local_order_id: "1",
        seq_hint: 9,
        buyer_name: "Hank",
        buyer_name_normalized: "hank",
        quantity: 1,
        raw_line: "9. Hank 黑鱼片 10盒",
        normalized_line: "9|hank 黑鱼片 10盒",
        status: "active",
        match_confidence: "unknown",
        items: [],
      },
    ];

    const result = applyTsPostValidation(orders, groupBuy);
    expect(result[0]?.items).toEqual([
      {
        group_buy_item_id: "gbi-fish",
        product_name: "黑鱼片",
        product_code: "P0001",
        variant_name: "1箱",
        quantity: 2,
      },
      {
        group_buy_item_id: "gbi-fish",
        product_name: "黑鱼片",
        product_code: "P0001",
        variant_name: "半箱",
        quantity: 1,
      },
    ]);
    expect(result[0]?.match_confidence).toBe("ts_subunit_rule");
  });
});
