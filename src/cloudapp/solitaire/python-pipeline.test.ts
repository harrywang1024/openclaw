import { describe, expect, it, vi } from "vitest";

vi.mock("node:child_process", () => {
  return {
    spawn: () => {
      const listeners: Record<string, Array<(value?: unknown) => void>> = {
        close: [],
        error: [],
      };
      const stdoutHandlers: Array<(chunk: unknown) => void> = [];
      const stderrHandlers: Array<(chunk: unknown) => void> = [];
      const child = {
        stdout: { on: (_event: string, handler: (chunk: unknown) => void) => stdoutHandlers.push(handler) },
        stderr: { on: (_event: string, handler: (chunk: unknown) => void) => stderrHandlers.push(handler) },
        on: (event: string, handler: (value?: unknown) => void) => {
          listeners[event] ||= [];
          listeners[event].push(handler);
        },
        stdin: {
          write: vi.fn(),
          end: vi.fn(() => {
            stdoutHandlers.forEach((handler) =>
              handler(
                JSON.stringify({
                  mode: "llm",
                  orders: [
                    {
                      seq: 2,
                      buyer: "Harry",
                      raw_line: "2. Harry 香梨 1",
                      normalized_line: "2. Harry 香梨 1",
                      items: [{ product_code: "P-PEAR", qty: 1, variant: "1箱" }],
                    },
                  ],
                }),
              ),
            );
            (listeners.close || []).forEach((handler) => handler(0));
          }),
        },
      };
      return child;
    },
  };
});

describe("maybeParseSnapshotWithPythonPipeline", () => {
  it("maps python pipeline product_code output back to group_buy_item_id", async () => {
    process.env.OPENCLAW_SOLITAIRE_PYTHON_PIPELINE_ENABLED = "1";
    const { maybeParseSnapshotWithPythonPipeline } = await import("./python-pipeline.js");

    const result = await maybeParseSnapshotWithPythonPipeline({
      rawText: "👉 接龙[2603L00001004]开始：\n2. Harry 香梨 1",
      seqLines: [{ seqHint: 2, rawLine: "2. Harry 香梨 1", normalizedLine: "2. Harry 香梨 1" }],
      groupBuy: {
        id: "gb-1",
        code: "2603L00001004",
        group_buy_items: [
          {
            id: "gbi-pear",
            product_code: "P-PEAR",
            product_name: "玉露香梨",
            product: { code: "P-PEAR", name: "玉露香梨", product_variants: [{ name: "1箱" }] },
          },
        ],
      },
    });

    expect(result).toEqual([
      {
        local_order_id: "sol-py-2-0",
        seq_hint: 2,
        buyer_name: "Harry",
        buyer_name_normalized: "harry",
        quantity: 1,
        raw_line: "2. Harry 香梨 1",
        normalized_line: "2. Harry 香梨 1",
        status: "active",
        match_confidence: "python_llm_pipeline",
        items: [
          {
            group_buy_item_id: "gbi-pear",
            product_name: "玉露香梨",
            product_code: "P-PEAR",
            quantity: 1,
            variant_name: "1箱",
          },
        ],
      },
    ]);
  });
});
