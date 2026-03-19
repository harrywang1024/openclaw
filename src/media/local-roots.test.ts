import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getDefaultMediaLocalRoots } from "./local-roots.js";

describe("getDefaultMediaLocalRoots", () => {
  const originalEnv = process.env.OPENCLAW_BUSINESS_ROUTER_MEDIA_ROOTS;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.OPENCLAW_BUSINESS_ROUTER_MEDIA_ROOTS;
    } else {
      process.env.OPENCLAW_BUSINESS_ROUTER_MEDIA_ROOTS = originalEnv;
    }
    vi.resetModules();
  });

  it("includes configured business router media roots", async () => {
    process.env.OPENCLAW_BUSINESS_ROUTER_MEDIA_ROOTS =
      "/tmp/router-media-a, /tmp/router-media-b ";
    const { getDefaultMediaLocalRoots: loadRoots } = await import("./local-roots.js");

    expect(loadRoots()).toEqual(
      expect.arrayContaining([
        path.resolve("/tmp/router-media-a"),
        path.resolve("/tmp/router-media-b"),
      ]),
    );
  });
});
