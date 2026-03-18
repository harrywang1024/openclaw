import {
  buildSolitaireLlmUserMessage,
  type ConfirmedContextOrder,
  type LlmExtraction,
  SOLITAIRE_LLM_SYSTEM_PROMPT,
} from "./llm-prompt.js";

type ChatCompletionsResponse = {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
};

export type LlmParsedOrder = {
  seq?: number;
  buyer?: string;
  items?: Array<{
    variant?: string;
    qty?: number;
    product_code?: string;
  }>;
};

export type LlmParseResult = {
  orders: LlmParsedOrder[];
  skipped: Array<Record<string, unknown>>;
  error?: string;
  _token_usage?: {
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
    estimated_cost_usd: number;
  };
};

export type FetchLike = (input: string, init?: RequestInit) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

export class SolitaireLlmParser {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(opts?: {
    apiKey?: string;
    model?: string;
    baseUrl?: string;
    fetchImpl?: FetchLike;
  }) {
    this.apiKey = String(opts?.apiKey || process.env.OPENAI_API_KEY || "").trim();
    this.model = String(opts?.model || process.env.OPENCLAW_SOLITAIRE_LLM_MODEL || "gpt-4o-mini").trim();
    this.baseUrl = String(
      opts?.baseUrl || process.env.OPENCLAW_SOLITAIRE_LLM_BASE_URL || "https://api.openai.com/v1",
    ).replace(/\/+$/u, "");
    this.fetchImpl = opts?.fetchImpl || (globalThis.fetch as FetchLike);

    if (!this.apiKey) {
      throw new Error("OpenAI API key not found");
    }
    if (typeof this.fetchImpl !== "function") {
      throw new Error("Fetch implementation not available");
    }
  }

  async parse(extraction: LlmExtraction, confirmedContext?: ConfirmedContextOrder[]): Promise<LlmParseResult> {
    if (!String(extraction.solitaireText || "").trim()) {
      return { orders: [], skipped: [] };
    }

    const userMessage = buildSolitaireLlmUserMessage(extraction, confirmedContext);
    const response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: this.model,
        messages: [
          { role: "system", content: SOLITAIRE_LLM_SYSTEM_PROMPT },
          { role: "user", content: userMessage },
        ],
        temperature: 0,
        response_format: { type: "json_object" },
      }),
    });

    const rawText = await response.text();
    if (!response.ok) {
      return {
        orders: [],
        skipped: [],
        error: `llm_http_${response.status}: ${rawText.slice(0, 400)}`,
      };
    }

    const payload = JSON.parse(rawText || "{}") as ChatCompletionsResponse;
    const content = payload.choices?.[0]?.message?.content || "{}";
    const result = JSON.parse(content) as LlmParseResult;
    result.orders = Array.isArray(result.orders) ? result.orders : [];
    result.skipped = Array.isArray(result.skipped) ? result.skipped : [];
    if (payload.usage) {
      const inputTokens = Number(payload.usage.prompt_tokens || 0);
      const outputTokens = Number(payload.usage.completion_tokens || 0);
      const totalTokens = Number(payload.usage.total_tokens || inputTokens + outputTokens);
      result._token_usage = {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        total_tokens: totalTokens,
        estimated_cost_usd: roundUsd(inputTokens * 0.15 / 1_000_000 + outputTokens * 0.6 / 1_000_000),
      };
    }
    return result;
  }
}

function roundUsd(value: number): number {
  return Math.round(Number(value || 0) * 1_000_000) / 1_000_000;
}
