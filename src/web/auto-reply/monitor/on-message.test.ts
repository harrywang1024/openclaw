import { beforeEach, describe, expect, it, vi } from "vitest";
import { createWebOnMessageHandler } from "./on-message.js";

const {
  processMessageMock,
  maybeBroadcastMessageMock,
  applyGroupGatingMock,
  updateLastRouteInBackgroundMock,
  maybeMirrorSolitaireSnapshotMock,
} = vi.hoisted(() => ({
  processMessageMock: vi.fn(),
  maybeBroadcastMessageMock: vi.fn(),
  applyGroupGatingMock: vi.fn(),
  updateLastRouteInBackgroundMock: vi.fn(),
  maybeMirrorSolitaireSnapshotMock: vi.fn(),
}));

vi.mock("../../../config/config.js", () => ({
  loadConfig: vi.fn(() => ({})),
}));

vi.mock("../../../globals.js", () => ({
  logVerbose: vi.fn(),
}));

vi.mock("../../../routing/resolve-route.js", () => ({
  resolveAgentRoute: vi.fn(() => ({
    agentId: "main",
    sessionKey: "agent:main:session",
    accountId: "default",
  })),
}));

vi.mock("./process-message.js", () => ({
  processMessage: processMessageMock,
}));

vi.mock("./broadcast.js", () => ({
  maybeBroadcastMessage: maybeBroadcastMessageMock,
}));

vi.mock("./group-gating.js", () => ({
  applyGroupGating: applyGroupGatingMock,
}));

vi.mock("./last-route.js", () => ({
  updateLastRouteInBackground: updateLastRouteInBackgroundMock,
}));

vi.mock("../../../cloudapp/solitaire/mirror.js", () => ({
  maybeMirrorSolitaireSnapshot: maybeMirrorSolitaireSnapshotMock,
}));

function createParams() {
  return {
    cfg: {} as never,
    verbose: false,
    connectionId: "conn-1",
    maxMediaBytes: 1024,
    groupHistoryLimit: 20,
    groupHistories: new Map(),
    groupMemberNames: new Map(),
    echoTracker: {
      has: vi.fn(() => false),
      forget: vi.fn(),
      rememberText: vi.fn(),
      buildCombinedKey: vi.fn(() => "combined-key"),
    },
    backgroundTasks: new Set<Promise<unknown>>(),
    replyResolver: vi.fn(),
    replyLogger: {
      warn: vi.fn(),
      debug: vi.fn(),
      info: vi.fn(),
    } as never,
    baseMentionConfig: {} as never,
    account: {},
  };
}

function createGroupMsg(body: string) {
  return {
    id: "m-1",
    from: "120363425450016342@g.us",
    conversationId: "120363425450016342@g.us",
    chatType: "group",
    to: "+10000000000",
    body,
    senderE164: "+14160000000",
    senderName: "Harry",
    selfE164: "+16477797938",
    accountId: "default",
  } as never;
}

describe("createWebOnMessageHandler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    maybeBroadcastMessageMock.mockResolvedValue(false);
    applyGroupGatingMock.mockReturnValue({ shouldProcess: true });
    maybeMirrorSolitaireSnapshotMock.mockResolvedValue(undefined);
    processMessageMock.mockResolvedValue(undefined);
  });

  it("mirrors a solitaire snapshot without running standard auto-reply", async () => {
    const handler = createWebOnMessageHandler(createParams());

    await handler(
      createGroupMsg("👉 接龙[2603L00001004]开始：\n1. 记得写好数量单位！\n2. Harry 香梨 1"),
    );

    await vi.waitFor(() => expect(maybeMirrorSolitaireSnapshotMock).toHaveBeenCalledTimes(1));
    expect(processMessageMock).not.toHaveBeenCalled();
    expect(maybeBroadcastMessageMock).not.toHaveBeenCalled();
    expect(applyGroupGatingMock).not.toHaveBeenCalled();
  });

  it("still runs standard auto-reply for ordinary group messages", async () => {
    const handler = createWebOnMessageHandler(createParams());

    await handler(createGroupMsg("大家好，今天几点发货？"));

    expect(processMessageMock).toHaveBeenCalledTimes(1);
  });
});
