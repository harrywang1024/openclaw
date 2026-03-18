import { formatCliCommand } from "../cli/command-format.js";
import type { PollInput } from "../polls.js";
import { DEFAULT_ACCOUNT_ID } from "../routing/session-key.js";

export type ActiveWebSendOptions = {
  gifPlayback?: boolean;
  accountId?: string;
  fileName?: string;
};

export type ActiveWebListener = {
  sendMessage: (
    to: string,
    text: string,
    mediaBuffer?: Buffer,
    mediaType?: string,
    options?: ActiveWebSendOptions,
  ) => Promise<{ messageId: string }>;
  sendPoll: (to: string, poll: PollInput) => Promise<{ messageId: string }>;
  sendReaction: (
    chatJid: string,
    messageId: string,
    emoji: string,
    fromMe: boolean,
    participant?: string,
  ) => Promise<void>;
  sendComposingTo: (to: string) => Promise<void>;
  close?: () => Promise<void>;
};

type ActiveWebListenerState = {
  currentListener: ActiveWebListener | null;
  listeners: Map<string, ActiveWebListener>;
};

const ACTIVE_WEB_LISTENER_STATE_KEY = Symbol.for("openclaw.web.active-listener");
const DEBUG_ACTIVE_WEB_LISTENER = process.env.OPENCLAW_DEBUG_ACTIVE_WEB_LISTENER === "1";

function debugActiveWebListener(
  event: string,
  detail: Record<string, unknown>,
): void {
  if (!DEBUG_ACTIVE_WEB_LISTENER) {
    return;
  }
  try {
    console.log(
      `[active-web-listener] ${event} ${JSON.stringify(detail)}`,
    );
  } catch {
    // Ignore debug logging failures.
  }
}

function getActiveWebListenerState(): ActiveWebListenerState {
  const globalScope = globalThis as typeof globalThis & {
    [ACTIVE_WEB_LISTENER_STATE_KEY]?: ActiveWebListenerState;
  };
  const existing = globalScope[ACTIVE_WEB_LISTENER_STATE_KEY];
  if (existing) {
    return existing;
  }
  const state: ActiveWebListenerState = {
    currentListener: null,
    listeners: new Map<string, ActiveWebListener>(),
  };
  globalScope[ACTIVE_WEB_LISTENER_STATE_KEY] = state;
  return state;
}

export function resolveWebAccountId(accountId?: string | null): string {
  return (accountId ?? "").trim() || DEFAULT_ACCOUNT_ID;
}

export function requireActiveWebListener(accountId?: string | null): {
  accountId: string;
  listener: ActiveWebListener;
} {
  const id = resolveWebAccountId(accountId);
  const state = getActiveWebListenerState();
  const listener = state.listeners.get(id) ?? null;
  debugActiveWebListener("require", {
    requestedAccountId: accountId ?? null,
    resolvedAccountId: id,
    found: Boolean(listener),
    knownAccountIds: Array.from(state.listeners.keys()),
  });
  if (!listener) {
    throw new Error(
      `No active WhatsApp Web listener (account: ${id}). Start the gateway, then link WhatsApp with: ${formatCliCommand(`openclaw channels login --channel whatsapp --account ${id}`)}.`,
    );
  }
  return { accountId: id, listener };
}

export function setActiveWebListener(listener: ActiveWebListener | null): void;
export function setActiveWebListener(
  accountId: string | null | undefined,
  listener: ActiveWebListener | null,
): void;
export function setActiveWebListener(
  accountIdOrListener: string | ActiveWebListener | null | undefined,
  maybeListener?: ActiveWebListener | null,
): void {
  const state = getActiveWebListenerState();
  const { accountId, listener } =
    typeof accountIdOrListener === "string"
      ? { accountId: accountIdOrListener, listener: maybeListener ?? null }
      : {
          accountId: DEFAULT_ACCOUNT_ID,
          listener: accountIdOrListener ?? null,
        };

  const id = resolveWebAccountId(accountId);
  if (!listener) {
    state.listeners.delete(id);
  } else {
    state.listeners.set(id, listener);
  }
  if (id === DEFAULT_ACCOUNT_ID) {
    state.currentListener = listener;
  }
  debugActiveWebListener("set", {
    resolvedAccountId: id,
    action: listener ? "register" : "clear",
    knownAccountIds: Array.from(state.listeners.keys()),
    currentListenerSet: Boolean(state.currentListener),
  });
}

export function getActiveWebListener(accountId?: string | null): ActiveWebListener | null {
  const id = resolveWebAccountId(accountId);
  return getActiveWebListenerState().listeners.get(id) ?? null;
}
