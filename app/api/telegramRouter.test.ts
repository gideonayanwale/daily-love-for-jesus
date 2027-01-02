import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./lib/env", () => ({
  env: {
    telegramBotToken: "test-bot-token",
    telegramChannelId: "-1001234567890",
    telegramWebhookSecret: "test-webhook-secret",
  },
}));

import { telegramRouter } from "./telegramRouter";

describe("Telegram instant webhook registration", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("registers the current public HTTPS API endpoint with Telegram", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, result: true }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const caller = telegramRouter.createCaller({
      req: new Request("https://api.example.test/api/trpc/telegram.registerWebhook"),
      resHeaders: new Headers(),
      user: { id: "elevated-admin", role: "elevated_admin" },
      isSuperAdmin: false,
    } as never);

    await expect(caller.registerWebhook()).resolves.toEqual({
      success: true,
      webhookUrl: "https://api.example.test/api/telegram/webhook",
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, options] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.telegram.org/bottest-bot-token/setWebhook");
    expect(JSON.parse(String(options.body))).toMatchObject({
      url: "https://api.example.test/api/telegram/webhook",
      secret_token: "test-webhook-secret",
      allowed_updates: ["channel_post", "message"],
      drop_pending_updates: false,
    });
  });

  it("rejects non-HTTPS webhook origins", async () => {
    const caller = telegramRouter.createCaller({
      req: new Request("http://api.example.test/api/trpc/telegram.registerWebhook"),
      resHeaders: new Headers(),
      user: { id: "elevated-admin", role: "elevated_admin" },
      isSuperAdmin: false,
    } as never);

    await expect(caller.registerWebhook()).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });

  it("rejects regular users from registering the webhook", async () => {
    const caller = telegramRouter.createCaller({
      req: new Request("https://api.example.test/api/trpc/telegram.registerWebhook"),
      resHeaders: new Headers(),
      user: { id: "regular-user", role: "user" },
      isSuperAdmin: false,
    } as never);

    await expect(caller.registerWebhook()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
