import {
  PROVISIONAL_ORDERS_FILE,
  SNAPSHOT_FILE,
  appendConversationAuditLine,
  listConversationRefs,
  readConversationFile,
  type ConversationRef,
} from "./local-store.js";
import { maybeEvaluateCutoffState } from "./cutoff-sync.js";
import {
  extractGroupBuyCodeFromSnapshot,
  lookupGroupBuyByCode,
  maybeSyncInventoryReservation,
} from "./reservation-sync.js";
import type { ProvisionalPayload } from "./types.js";

type SnapshotPayload = {
  snapshot_hash?: string;
  raw_text?: string;
};

let timer: NodeJS.Timeout | null = null;
let running = false;

export function startSolitaireStockRecoveryPoller(): void {
  if (!pollerEnabled() || timer) {
    return;
  }
  const intervalMs = resolveIntervalMs();
  timer = setInterval(() => {
    void runOnce().catch((err) => {
      console.warn(`[solitaire.recovery] poll failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  }, intervalMs);
}

export function stopSolitaireStockRecoveryPoller(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

async function runOnce(): Promise<void> {
  if (running) {
    return;
  }
  running = true;
  try {
    const refs = await listConversationRefs("whatsapp");
    for (const ref of refs) {
      await reevaluateConversation(ref);
    }
  } finally {
    running = false;
  }
}

export async function reevaluateConversation(ref: ConversationRef): Promise<void> {
  const snapshot = await readConversationFile<SnapshotPayload>(ref, SNAPSHOT_FILE);
  const provisional = await readConversationFile<ProvisionalPayload>(ref, PROVISIONAL_ORDERS_FILE);
  const rawText = String(snapshot?.raw_text || "").trim();
  const snapshotHash = String(snapshot?.snapshot_hash || "").trim();
  if (!rawText || !snapshotHash || !provisional?.orders?.length) {
    return;
  }

  const groupBuyCode = extractGroupBuyCodeFromSnapshot(rawText);
  if (!groupBuyCode) {
    return;
  }
  const lookup = await lookupGroupBuyByCode(groupBuyCode);
  if (!lookup.ok) {
    return;
  }

  if (reservationSyncEnabled()) {
    await maybeSyncInventoryReservation({
      ref,
      rawText,
      snapshotHash,
      provisional,
    });
  } else {
    await maybeEvaluateCutoffState({
      ref,
      groupBuy: lookup.data,
      provisional,
      snapshotHash,
      rawText,
    });
  }
  await appendConversationAuditLine(ref, {
    event: "cutoff_repolled",
    snapshot_hash: snapshotHash,
    group_buy_code: groupBuyCode,
  });
}

function pollerEnabled(): boolean {
  return process.env.OPENCLAW_SOLITAIRE_STOCK_RECOVERY_POLL_ENABLED === "1";
}

function resolveIntervalMs(): number {
  const raw = Number(process.env.OPENCLAW_SOLITAIRE_STOCK_RECOVERY_POLL_MS || 15000);
  if (!Number.isFinite(raw) || raw < 5000) {
    return 15000;
  }
  return Math.round(raw);
}

function reservationSyncEnabled(): boolean {
  return process.env.OPENCLAW_SOLITAIRE_RESERVATION_SYNC_ENABLED === "1";
}
