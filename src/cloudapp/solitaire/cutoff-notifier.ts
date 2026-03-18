import type {
  LineAnnotation,
  LineShortfall,
  ProductCutoffNotice,
  RecoveredShortfall,
} from "./cutoff-engine.js";
import type { ConversationRef } from "./local-store.js";

type PreviousCutoffState = {
  shortfalls?: LineShortfall[];
};

type NotificationPlan = {
  hasChanges: boolean;
  text: string;
  newProductNotices: ProductCutoffNotice[];
  changedShortfalls: LineShortfall[];
  recoveredShortfalls: RecoveredShortfall[];
};

export function buildCutoffNotificationPlan(input: {
  rawText: string;
  previousState?: PreviousCutoffState | null;
  shortfalls: LineShortfall[];
  recoveredShortfalls: RecoveredShortfall[];
  productCutoffNotices: Record<string, ProductCutoffNotice>;
  lineAnnotations: Record<string, LineAnnotation[]>;
}): NotificationPlan {
  const previousShortfalls = Array.isArray(input.previousState?.shortfalls)
    ? input.previousState!.shortfalls!
    : [];
  const previousByKey = new Map(previousShortfalls.map((item) => [shortfallKey(item), item]));
  const previousItemIds = new Set(previousShortfalls.map((item) => item.itemId));

  const newProductNotices = Object.values(input.productCutoffNotices).filter(
    (notice) => !previousItemIds.has(notice.itemId),
  );

  const changedShortfalls = input.shortfalls.filter((item) => {
    const previous = previousByKey.get(shortfallKey(item));
    return (
      !previous ||
      roundQty(previous.missingQty) !== roundQty(item.missingQty) ||
      roundQty(previous.allocatedQty) !== roundQty(item.allocatedQty)
    );
  });

  return {
    hasChanges:
      newProductNotices.length > 0 ||
      changedShortfalls.length > 0 ||
      input.recoveredShortfalls.length > 0,
    text: renderAnnotatedSnapshot(input.rawText, input.lineAnnotations),
    newProductNotices,
    changedShortfalls,
    recoveredShortfalls: input.recoveredShortfalls,
  };
}

export async function sendCutoffNotification(input: {
  ref: ConversationRef;
  text: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const conversationId = String(input.ref.conversationId || "").trim();
  const text = String(input.text || "").trim();
  if (!conversationId || !text) {
    return { ok: false, error: "missing conversation or text" };
  }

  try {
    const { sendMessageWhatsApp } = await import("../../web/outbound.js");
    await sendMessageWhatsApp(conversationId, text, {
      verbose: false,
      accountId: process.env.OPENCLAW_WHATSAPP_ACCOUNT_ID || undefined,
    });
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  }
}

function shortfallKey(item: { seqHint: number; itemId: string }): string {
  return `${item.seqHint}:${item.itemId}`;
}

function roundQty(value: number): number {
  return Math.round(Number(value || 0) * 1000) / 1000;
}

function formatQty(value: number): string {
  const rounded = roundQty(value);
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function renderAnnotatedSnapshot(rawText: string, lineAnnotations: Record<string, LineAnnotation[]>): string {
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .filter((line) => !isSystemAnnotationLine(line.trim()));
  const rendered: string[] = [];

  for (const line of lines) {
    rendered.push(line);
    const match = line.trim().match(/^(\d+)\s*[.、\s]\s*(.+)$/u);
    if (!match) {
      continue;
    }
    const seqHint = String(Number(match[1]));
    const annotations = lineAnnotations[seqHint] || [];
    for (const annotation of annotations) {
      rendered.push(annotation.text);
    }
  }

  return rendered.join("\n").trim();
}

function isSystemAnnotationLine(line: string): boolean {
  if (!line) {
    return false;
  }
  return (
    /^（库存不足，锁定\d+(?:\.\d+)?，[^\n]+截单）$/u.test(line) ||
    /^🛑\s*\S+\s*库存不足/u.test(line)
  );
}
