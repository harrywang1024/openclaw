import { describe, expect, it, vi } from "vitest";
import { SolitaireLlmParser } from "./llm-parser.js";
import { SOLITAIRE_LLM_SYSTEM_PROMPT } from "./llm-prompt.js";

describe("SolitaireLlmParser", () => {
  it("sends python-aligned prompt payloads to chat completions", async () => {
    const fetchMock = vi.fn(async (_input: string, init?: RequestInit) => ({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ orders: [], skipped: [] }) } }],
          usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
        }),
    }));

    const parser = new SolitaireLlmParser({
      apiKey: "test-key",
      fetchImpl: fetchMock,
    });

    const result = await parser.parse({
      singleProduct: true,
      solitaireText: "2. Harry 1",
      products: [{ code: "P1", name: "黑鱼片", variants: [{ name: "1箱", price: 20 }] }],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] || [];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(init?.method).toBe("POST");
    const body = JSON.parse(String(init?.body || "{}"));
    expect(body.model).toBe("gpt-4o-mini");
    expect(body.temperature).toBe(0);
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.messages[0].content).toBe(SOLITAIRE_LLM_SYSTEM_PROMPT);
    expect(body.messages[1].content).toContain("产品: 黑鱼片(P1)");
    expect(result._token_usage).toEqual({
      input_tokens: 120,
      output_tokens: 30,
      total_tokens: 150,
      estimated_cost_usd: 0.000036,
    });
  });

  it("returns a normalized error payload on non-200 responses", async () => {
    const parser = new SolitaireLlmParser({
      apiKey: "test-key",
      fetchImpl: async () => ({
        ok: false,
        status: 429,
        text: async () => "rate limited",
      }),
    });

    const result = await parser.parse({
      singleProduct: true,
      solitaireText: "2. Harry 1",
      products: [{ code: "P1", name: "黑鱼片" }],
    });

    expect(result).toEqual({
      orders: [],
      skipped: [],
      error: "llm_http_429: rate limited",
    });
  });
});
