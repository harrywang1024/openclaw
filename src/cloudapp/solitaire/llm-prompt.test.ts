import { describe, expect, it } from "vitest";
import { buildSolitaireLlmUserMessage, SOLITAIRE_LLM_SYSTEM_PROMPT } from "./llm-prompt.js";

describe("SOLITAIRE_LLM_SYSTEM_PROMPT", () => {
  it("keeps key parsing rules copied from the python pipeline", () => {
    expect(SOLITAIRE_LLM_SYSTEM_PROMPT).toContain("纯数字（没有跟\"盒\"、\"个\"等子单位后缀）一律视为完整规格");
    expect(SOLITAIRE_LLM_SYSTEM_PROMPT).toContain("产品识别优先级（多产品非常重要）");
    expect(SOLITAIRE_LLM_SYSTEM_PROMPT).toContain("只返回 JSON，不要有任何其他文字");
    expect(SOLITAIRE_LLM_SYSTEM_PROMPT).toContain("\"N楼拼\"");
  });
});

describe("buildSolitaireLlmUserMessage", () => {
  it("renders single-product messages in the python format", () => {
    const message = buildSolitaireLlmUserMessage({
      singleProduct: true,
      solitaireText: "2. Harry 1",
      products: [
        {
          code: "P0001",
          name: "黑鱼片",
          variants: [
            { name: "1箱", subUnit: "4盒", price: 17.99 },
            { name: "半箱", subUnit: "2盒", price: 9.9 },
          ],
        },
      ],
    });

    expect(message).toContain("产品: 黑鱼片(P0001)");
    expect(message).toContain("变体规格:");
    expect(message).toContain("  - 1箱 = 4盒, $17.99");
    expect(message).toContain("接龙:\n2. Harry 1");
  });

  it("renders multi-product messages with aliases, variants, and confirmed context", () => {
    const message = buildSolitaireLlmUserMessage(
      {
        singleProduct: false,
        solitaireText: "2. Harry 柑2\n3. Li 茭白1",
        products: [
          {
            code: "P0002",
            name: "沃柑礼盒",
            aliases: ["礼盒", "芦柑"],
            variants: [{ name: "1箱", price: 20 }],
          },
          {
            code: "P0003",
            name: "菱白",
            aliases: ["茭白"],
            variants: [{ name: "1份", price: 8 }],
          },
        ],
      },
      [{ seq: 1, buyer: "Amy", items: [{ variant: "1箱", qty: 1 }] }],
    );

    expect(message).toContain("产品列表:");
    expect(message).toContain("1. 沃柑礼盒(P0002) - 别名: 礼盒, 芦柑, 柑 - 变体: 1箱 $20");
    expect(message).toContain("2. 菱白(P0003) - 别名: 茭白 - 变体: 1份 $8");
    expect(message).toContain("已确认订单（仅供楼层引用参考，不需要解析）:");
    expect(message).toContain("seq=1 Amy: 1箱×1");
    expect(message).toContain("接龙:\n2. Harry 柑2\n3. Li 茭白1");
  });
});
