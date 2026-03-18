import { describe, expect, it } from "vitest";
import { parseSolitaireLine } from "./itemized-parser.js";

describe("parseSolitaireLine", () => {
  it("keeps single-item parsing backward compatible while emitting itemized requests", () => {
    const result = parseSolitaireLine("2. Harry 3", {
      id: "gb-1",
      code: "GB1",
      group_buy_items: [{ id: "gbi-fish", product_name: "黑鱼片", product_group_price: "20" }],
    });

    expect(result).toEqual({
      buyerName: "Harry",
      quantity: 3,
      items: [{ group_buy_item_id: "gbi-fish", product_name: "黑鱼片", quantity: 3 }],
      matchConfidence: "single_item_fallback",
    });
  });

  it("extracts per-item quantities for common multi-item solitaire lines", () => {
    const result = parseSolitaireLine("8. Wang 黑鱼片 3 苹果 2", {
      id: "gb-1",
      code: "GB1",
      group_buy_items: [
        { id: "gbi-fish", product_name: "黑鱼片" },
        { id: "gbi-apple", product_name: "苹果" },
      ],
    });

    expect(result).toEqual({
      buyerName: "Wang",
      quantity: 5,
      items: [
        { group_buy_item_id: "gbi-fish", product_name: "黑鱼片", quantity: 3 },
        { group_buy_item_id: "gbi-apple", product_name: "苹果", quantity: 2 },
      ],
      matchConfidence: "multi_item_keyword",
    });
  });

  it("parses buyer name before a single matched product keyword in multi-item group buys", () => {
    const result = parseSolitaireLine("2. Harry 香梨 1", {
      id: "gb-1",
      code: "GB1",
      group_buy_items: [
        { id: "gbi-pear", product_name: "香梨" },
        { id: "gbi-radish", product_name: "萝卜" },
      ],
    });

    expect(result).toEqual({
      buyerName: "Harry",
      quantity: 1,
      items: [{ group_buy_item_id: "gbi-pear", product_name: "香梨", quantity: 1 }],
      matchConfidence: "multi_item_keyword",
    });
  });

  it("parses buyer name once and accumulates multiple item requests", () => {
    const result = parseSolitaireLine("3. Harry 香梨 1 萝卜 2", {
      id: "gb-1",
      code: "GB1",
      group_buy_items: [
        { id: "gbi-pear", product_name: "香梨" },
        { id: "gbi-radish", product_name: "萝卜" },
      ],
    });

    expect(result).toEqual({
      buyerName: "Harry",
      quantity: 3,
      items: [
        { group_buy_item_id: "gbi-pear", product_name: "香梨", quantity: 1 },
        { group_buy_item_id: "gbi-radish", product_name: "萝卜", quantity: 2 },
      ],
      matchConfidence: "multi_item_keyword",
    });
  });

  it("matches common Chinese suffix aliases for product names", () => {
    const result = parseSolitaireLine("2. Harry 香梨 1 萝卜 2", {
      id: "gb-1",
      code: "GB1",
      group_buy_items: [
        { id: "gbi-pear", product_name: "玉露香梨" },
        { id: "gbi-radish", product_name: "冰淇淋萝卜" },
      ],
    });

    expect(result).toEqual({
      buyerName: "Harry",
      quantity: 3,
      items: [
        { group_buy_item_id: "gbi-pear", product_name: "玉露香梨", quantity: 1 },
        { group_buy_item_id: "gbi-radish", product_name: "冰淇淋萝卜", quantity: 2 },
      ],
      matchConfidence: "multi_item_keyword",
    });
  });

  it("matches explicit product aliases supplied by backend metadata", () => {
    const result = parseSolitaireLine("2. Harry 芦柑 1", {
      id: "gb-1",
      code: "GB1",
      group_buy_items: [
        { id: "gbi-orange", product_name: "沃柑礼盒", product_aliases: ["芦柑", "柑"] },
        { id: "gbi-radish", product_name: "冰淇淋萝卜" },
      ],
    });

    expect(result).toEqual({
      buyerName: "Harry",
      quantity: 1,
      items: [{ group_buy_item_id: "gbi-orange", product_name: "沃柑礼盒", quantity: 1 }],
      matchConfidence: "multi_item_keyword",
    });
  });

  it("matches business aliases copied from the python pipeline", () => {
    const result = parseSolitaireLine("2. Harry 柑 2 茭白 1", {
      id: "gb-1",
      code: "GB1",
      group_buy_items: [
        { id: "gbi-gift", product_name: "沃柑礼盒" },
        { id: "gbi-jiaobai", product_name: "菱白" },
      ],
    });

    expect(result).toEqual({
      buyerName: "Harry",
      quantity: 3,
      items: [
        { group_buy_item_id: "gbi-gift", product_name: "沃柑礼盒", quantity: 2 },
        { group_buy_item_id: "gbi-jiaobai", product_name: "菱白", quantity: 1 },
      ],
      matchConfidence: "multi_item_keyword",
    });
  });

  it("matches python-style catalog aliases such as 花蛤肉 and 鸡", () => {
    const result = parseSolitaireLine("5. Li 花蛤肉 2 鸡 1", {
      id: "gb-1",
      code: "GB1",
      group_buy_items: [
        { id: "gbi-clam", product_name: "鲜冻花蛤肉" },
        { id: "gbi-chicken", product_name: "跑山鸡" },
      ],
    });

    expect(result).toEqual({
      buyerName: "Li",
      quantity: 3,
      items: [
        { group_buy_item_id: "gbi-clam", product_name: "鲜冻花蛤肉", quantity: 2 },
        { group_buy_item_id: "gbi-chicken", product_name: "跑山鸡", quantity: 1 },
      ],
      matchConfidence: "multi_item_keyword",
    });
  });

  it("maps product keyword plus bare number to the hinted product like python post-validation", () => {
    const result = parseSolitaireLine("2. Harry 芦柑2", {
      id: "gb-1",
      code: "GB1",
      group_buy_items: [
        { id: "gbi-gift", product_name: "沃柑礼盒" },
        { id: "gbi-jiaobai", product_name: "菱白" },
      ],
    });

    expect(result).toEqual({
      buyerName: "Harry",
      quantity: 2,
      items: [{ group_buy_item_id: "gbi-gift", product_name: "沃柑礼盒", quantity: 2 }],
      matchConfidence: "multi_item_keyword",
    });
  });

  it("maps short business alias plus bare number to the hinted product", () => {
    const result = parseSolitaireLine("2. Harry 柑2", {
      id: "gb-1",
      code: "GB1",
      group_buy_items: [
        { id: "gbi-gift", product_name: "沃柑礼盒" },
        { id: "gbi-jiaobai", product_name: "菱白" },
      ],
    });

    expect(result).toEqual({
      buyerName: "Harry",
      quantity: 2,
      items: [{ group_buy_item_id: "gbi-gift", product_name: "沃柑礼盒", quantity: 2 }],
      matchConfidence: "multi_item_keyword",
    });
  });

  it("falls back safely when no product keyword can be matched", () => {
    const result = parseSolitaireLine("9. Li 2", {
      id: "gb-1",
      code: "GB1",
      group_buy_items: [
        { id: "gbi-fish", product_name: "黑鱼片" },
        { id: "gbi-apple", product_name: "苹果" },
      ],
    });

    expect(result).toEqual({
      buyerName: "Li",
      quantity: 2,
      items: [],
      matchConfidence: "unknown",
    });
  });
});
