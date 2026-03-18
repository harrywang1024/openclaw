import { describe, expect, it } from "vitest";
import { evaluateCutoffState, type LineShortfall } from "./cutoff-engine.js";

describe("evaluateCutoffState", () => {
  it("partially fills the last line without changing the original line content", () => {
    const result = evaluateCutoffState({
      orders: [
        {
          localOrderId: "sol-1",
          seqHint: 2,
          buyerName: "Harry",
          rawLine: "2. Harry 黑鱼片 1",
          items: [{ itemId: "gbi-fish", productName: "黑鱼片", requestedQty: 1 }],
        },
        {
          localOrderId: "sol-2",
          seqHint: 4,
          buyerName: "Belinda",
          rawLine: "4. Belinda 黑鱼片 4",
          items: [{ itemId: "gbi-fish", productName: "黑鱼片", requestedQty: 4 }],
        },
      ],
      availability: [{ itemId: "gbi-fish", productName: "黑鱼片", availableQty: 3 }],
    });

    expect(result.lineAllocations[1]?.rawLine).toBe("4. Belinda 黑鱼片 4");
    expect(result.lineAllocations[1]?.items).toEqual([
      {
        itemId: "gbi-fish",
        productName: "黑鱼片",
        requestedQty: 4,
        allocatedQty: 2,
        missingQty: 2,
      },
    ]);
    expect(result.lineAnnotations["4"]?.[0]?.text).toContain("锁定2");
    expect(result.lineAnnotations["4"]?.[0]?.text).toContain("黑鱼片截单");
    expect(result.productCutoffNotices["gbi-fish"]?.text).toContain("暂停继续接单");
  });

  it("clears prior shortfall annotations once recovered stock fully backfills them", () => {
    const previousShortfalls: LineShortfall[] = [
      {
        localOrderId: "sol-2",
        seqHint: 4,
        buyerName: "Belinda",
        rawLine: "4. Belinda 黑鱼片 4",
        itemId: "gbi-fish",
        productName: "黑鱼片",
        requestedQty: 4,
        allocatedQty: 2,
        missingQty: 2,
      },
    ];

    const result = evaluateCutoffState({
      orders: [
        {
          localOrderId: "sol-1",
          seqHint: 2,
          buyerName: "Harry",
          rawLine: "2. Harry 黑鱼片 1",
          items: [{ itemId: "gbi-fish", productName: "黑鱼片", requestedQty: 1 }],
        },
        {
          localOrderId: "sol-2",
          seqHint: 4,
          buyerName: "Belinda",
          rawLine: "4. Belinda 黑鱼片 4",
          items: [{ itemId: "gbi-fish", productName: "黑鱼片", requestedQty: 4 }],
        },
      ],
      availability: [{ itemId: "gbi-fish", productName: "黑鱼片", availableQty: 5 }],
      previousShortfalls,
    });

    expect(result.shortfalls).toEqual([]);
    expect(result.lineAnnotations["4"]).toBeUndefined();
    expect(result.productCutoffNotices["gbi-fish"]).toBeUndefined();
    expect(result.recoveredShortfalls).toEqual([
      {
        seqHint: 4,
        itemId: "gbi-fish",
        productName: "黑鱼片",
        previouslyMissingQty: 2,
        recoveredQty: 2,
      },
    ]);
  });

  it("keeps partial cutoff isolated to the sold out product when multiple products exist", () => {
    const result = evaluateCutoffState({
      orders: [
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
      ],
      availability: [
        { itemId: "gbi-fish", productName: "黑鱼片", availableQty: 1 },
        { itemId: "gbi-apple", productName: "苹果", availableQty: 10 },
      ],
    });

    expect(result.lineAllocations[0]?.items).toEqual([
      {
        itemId: "gbi-fish",
        productName: "黑鱼片",
        requestedQty: 3,
        allocatedQty: 1,
        missingQty: 2,
      },
      {
        itemId: "gbi-apple",
        productName: "苹果",
        requestedQty: 2,
        allocatedQty: 2,
        missingQty: 0,
      },
    ]);
    expect(Object.keys(result.productCutoffNotices)).toEqual(["gbi-fish"]);
  });
});
