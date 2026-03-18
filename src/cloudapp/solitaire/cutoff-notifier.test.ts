import { describe, expect, it } from "vitest";
import { buildCutoffNotificationPlan } from "./cutoff-notifier.js";

describe("buildCutoffNotificationPlan", () => {
  it("renders a full snapshot with inline cutoff annotation", () => {
    const result = buildCutoffNotificationPlan({
      rawText: "👉 接龙[2603L00001004]开始：\n1. 记得写好数量单位！\n11. will 100",
      previousState: null,
      shortfalls: [
        {
          localOrderId: "o1",
          seqHint: 11,
          buyerName: "will",
          rawLine: "11. will 100",
          itemId: "pear",
          productName: "玉露香梨",
          requestedQty: 100,
          allocatedQty: 0,
          missingQty: 100,
        },
      ],
      recoveredShortfalls: [],
      productCutoffNotices: {
        pear: {
          itemId: "pear",
          productName: "玉露香梨",
          text: "🛑 玉露香梨 库存不足，当前商品暂停继续接单；恢复后会优先补之前欠单。",
        },
      },
      lineAnnotations: {
        "11": [
          {
            kind: "partial_fill",
            seqHint: 11,
            itemId: "pear",
            productName: "玉露香梨",
            allocatedQty: 89,
            missingQty: 11,
            text: "（库存不足，锁定89，玉露香梨截单）",
          },
        ],
      },
    });

    expect(result.hasChanges).toBe(true);
    expect(result.text).toContain("11. will 100");
    expect(result.text).toContain("（库存不足，锁定89，玉露香梨截单）");
  });

  it("renders clean snapshot when recovery clears prior annotations", () => {
    const result = buildCutoffNotificationPlan({
      rawText: "👉 接龙[2603L00001004]开始：\n1. 记得写好数量单位！\n11. will 100",
      previousState: {
        shortfalls: [
          {
            localOrderId: "o1",
            seqHint: 11,
            buyerName: "will",
            rawLine: "11. will 100",
            itemId: "pear",
            productName: "玉露香梨",
            requestedQty: 100,
            allocatedQty: 0,
            missingQty: 100,
          },
        ],
      },
      shortfalls: [],
      recoveredShortfalls: [
        {
          seqHint: 11,
          itemId: "pear",
          productName: "玉露香梨",
          previouslyMissingQty: 100,
          recoveredQty: 100,
        },
      ],
      productCutoffNotices: {},
      lineAnnotations: {},
    });

    expect(result.hasChanges).toBe(true);
    expect(result.text).toContain("11. will 100");
    expect(result.text).not.toContain("库存不足");
  });

  it("strips stale system annotations before rendering the latest cutoff text", () => {
    const result = buildCutoffNotificationPlan({
      rawText:
        "👉 接龙[2603L00001004]开始：\n2. Harry 香梨 2\n12. dudu 20\n（库存不足，锁定4，玉露香梨截单）\n（库存不足，锁定0，玉露香梨截单）\n🛑 玉露香梨 库存不足，当前商品暂停继续接单；恢复后会优先补之前欠单。",
      previousState: null,
      shortfalls: [
        {
          localOrderId: "sol-ts-12-0",
          seqHint: 12,
          buyerName: "dudu",
          rawLine: "12. dudu 20",
          itemId: "pear",
          productName: "玉露香梨",
          requestedQty: 20,
          allocatedQty: 6,
          missingQty: 14,
        },
      ],
      recoveredShortfalls: [],
      productCutoffNotices: {
        pear: {
          itemId: "pear",
          productName: "玉露香梨",
          text: "🛑 玉露香梨 库存不足，当前商品暂停继续接单；恢复后会优先补之前欠单。",
        },
      },
      lineAnnotations: {
        "12": [
          {
            kind: "partial_fill",
            seqHint: 12,
            itemId: "pear",
            productName: "玉露香梨",
            allocatedQty: 6,
            missingQty: 14,
            text: "（库存不足，锁定6，玉露香梨截单）",
          },
        ],
      },
    });

    expect(result.text).toContain("12. dudu 20\n（库存不足，锁定6，玉露香梨截单）");
    expect(result.text).not.toContain("锁定4");
    expect(result.text).not.toContain("锁定0");
    expect(result.text.match(/库存不足，锁定/g)?.length).toBe(1);
  });
});
