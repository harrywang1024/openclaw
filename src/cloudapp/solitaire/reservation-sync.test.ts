import { describe, expect, it } from "vitest";
import { buildBotStatsPayload, extractGroupBuyCodeFromSnapshot } from "./reservation-sync.js";

describe("extractGroupBuyCodeFromSnapshot", () => {
  it("extracts group buy code from snapshot title", () => {
    const raw = "👉 接龙[2603L00001003]开始：\n1. 王姐 2";
    expect(extractGroupBuyCodeFromSnapshot(raw)).toBe("2603L00001003");
  });

  it("returns null when no title exists", () => {
    const raw = "1. 王姐 2\n2. 李姐 1";
    expect(extractGroupBuyCodeFromSnapshot(raw)).toBeNull();
  });
});

describe("buildBotStatsPayload", () => {
  it("builds single-item realtime stats from provisional orders", () => {
    const payload = buildBotStatsPayload({
      groupBuy: {
        id: "gb-1",
        code: "2603L00001003",
        group_buy_items: [
          {
            id: "gbi-1",
            product_name: "黑鱼片",
            product_group_price: "20.0",
          },
        ],
      },
      provisional: {
        version: 1,
        snapshot_hash: "sha256:test",
        orders: [
          {
            local_order_id: "a",
            seq_hint: 2,
            buyer_name: "Harry",
            buyer_name_normalized: "harry",
            quantity: 1,
            raw_line: "2. Harry 1",
            normalized_line: "2|harry 1",
            status: "active",
            match_confidence: "single_item_fallback",
            items: [{ group_buy_item_id: "gbi-1", product_name: "黑鱼片", quantity: 1 }],
          },
          {
            local_order_id: "b",
            seq_hint: 4,
            buyer_name: "Belinda",
            buyer_name_normalized: "belinda",
            quantity: 4,
            raw_line: "4. Belinda 4",
            normalized_line: "4|belinda 4",
            status: "active",
            match_confidence: "single_item_fallback",
            items: [{ group_buy_item_id: "gbi-1", product_name: "黑鱼片", quantity: 4 }],
          },
        ],
      },
    });

    expect(payload).toEqual({
      order_count: 2,
      total_amount: 100,
      items: {
        "gbi-1": {
          product_name: "黑鱼片",
          quantity: 5,
          amount: 100,
        },
      },
    });
  });

  it("builds per-item realtime stats for multi-item group buys when itemized orders exist", () => {
    const payload = buildBotStatsPayload({
      groupBuy: {
        id: "gb-1",
        code: "2603L00001003",
        group_buy_items: [
          { id: "gbi-1", product_name: "黑鱼片", product_group_price: "20" },
          { id: "gbi-2", product_name: "苹果", product_group_price: "8" },
        ],
      },
      provisional: {
        version: 1,
        snapshot_hash: "sha256:test",
        orders: [
          {
            local_order_id: "a",
            seq_hint: 2,
            buyer_name: "Harry",
            buyer_name_normalized: "harry",
            quantity: 1,
            raw_line: "2. Harry 黑鱼片 1 苹果 2",
            normalized_line: "2|harry 黑鱼片 1 苹果 2",
            status: "active",
            match_confidence: "multi_item_keyword",
            items: [
              { group_buy_item_id: "gbi-1", product_name: "黑鱼片", quantity: 1 },
              { group_buy_item_id: "gbi-2", product_name: "苹果", quantity: 2 },
            ],
          },
        ],
      },
    });

    expect(payload).toEqual({
      order_count: 1,
      total_amount: 36,
      items: {
        "gbi-1": {
          product_name: "黑鱼片",
          quantity: 1,
          amount: 20,
        },
        "gbi-2": {
          product_name: "苹果",
          quantity: 2,
          amount: 16,
        },
      },
    });
  });
});
