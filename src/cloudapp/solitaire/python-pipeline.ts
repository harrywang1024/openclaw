import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { GroupBuyLookup, ProvisionalOrder } from "./types.js";

type SeqLine = {
  seqHint: number;
  rawLine: string;
  normalizedLine: string;
};

type PythonPipelineResult = {
  orders?: Array<{
    seq?: number;
    buyer?: string;
    quantity?: number;
    items?: Array<{
      product_code?: string;
      variant?: string;
      qty?: number;
    }>;
    raw_line?: string;
    normalized_line?: string;
    _source?: string;
  }>;
  warning?: string;
  mode?: string;
};

const PYTHON_BRIDGE_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../scripts/solitaire_python_pipeline_bridge.py",
);

export async function maybeParseSnapshotWithPythonPipeline(args: {
  rawText: string;
  seqLines: SeqLine[];
  groupBuy?: GroupBuyLookup;
}): Promise<ProvisionalOrder[] | null> {
  if (process.env.OPENCLAW_SOLITAIRE_PYTHON_PIPELINE_ENABLED !== "1") {
    return null;
  }
  if (!args.groupBuy || args.seqLines.length === 0) {
    return null;
  }

  const payload = {
    raw_text: args.rawText,
    group_buy_code: args.groupBuy.code,
    group_buy: args.groupBuy,
    seq_lines: args.seqLines.map((line) => ({
      seq_hint: line.seqHint,
      raw_line: line.rawLine,
      normalized_line: line.normalizedLine,
    })),
    use_llm: process.env.OPENCLAW_SOLITAIRE_PYTHON_PIPELINE_USE_LLM !== "0",
  };

  const raw = await runPythonBridge(payload);
  if (!raw?.orders?.length) {
    return null;
  }

  return raw.orders.map((order, index) => {
    const seqHint = Number(order.seq || args.seqLines[index]?.seqHint || 0);
    const rawLine =
      String(order.raw_line || args.seqLines.find((line) => line.seqHint === seqHint)?.rawLine || "").trim();
    const normalizedLine =
      String(
        order.normalized_line ||
          args.seqLines.find((line) => line.seqHint === seqHint)?.normalizedLine ||
          rawLine,
      ).trim();
    const items = (order.items || [])
      .map((item) => {
        const productCode = String(item.product_code || "").trim();
        if (!productCode) {
          return null;
        }
        const matchedGroupBuyItem = (args.groupBuy?.group_buy_items || []).find((candidate) => {
          const candidateCode = String(candidate.product_code || candidate.product?.code || "").trim();
          return candidateCode && candidateCode === productCode;
        });
        const groupBuyItemId = String(matchedGroupBuyItem?.id || "").trim();
        if (!groupBuyItemId) {
          return null;
        }
        return {
          group_buy_item_id: groupBuyItemId,
          product_name: String(
            matchedGroupBuyItem?.product_name || matchedGroupBuyItem?.product?.name || productCode,
          ).trim(),
          product_code: productCode,
          quantity: sanitizeQty(item.qty),
          variant_name: String(item.variant || "").trim() || undefined,
        };
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item));

    const totalQuantity = items.reduce((sum, item) => sum + item.quantity, 0) || sanitizeQty(order.quantity);
    return {
      local_order_id: `sol-py-${seqHint}-${index}`,
      seq_hint: seqHint,
      buyer_name: String(order.buyer || "unknown").trim() || "unknown",
      buyer_name_normalized: String(order.buyer || "unknown").trim().toLowerCase() || "unknown",
      quantity: totalQuantity || 1,
      raw_line: rawLine,
      normalized_line: normalizedLine,
      status: "active",
      match_confidence: raw.mode === "llm" ? "python_llm_pipeline" : "python_pipeline_fallback",
      items,
    } satisfies ProvisionalOrder;
  });
}

async function runPythonBridge(payload: Record<string, unknown>): Promise<PythonPipelineResult | null> {
  return new Promise((resolve) => {
    const child = spawn("python3", [PYTHON_BRIDGE_PATH], {
      cwd: process.cwd(),
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk || "");
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk || "");
    });
    child.on("error", () => resolve(null));
    child.on("close", (code) => {
      if (code !== 0 || !stdout.trim()) {
        if (stderr.trim()) {
          console.warn(`[solitaire.python-pipeline] ${stderr.trim()}`);
        }
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(stdout) as PythonPipelineResult);
      } catch {
        resolve(null);
      }
    });

    child.stdin.write(JSON.stringify(payload));
    child.stdin.end();
  });
}

function sanitizeQty(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return 0;
  }
  return Math.round(num * 1000) / 1000;
}
