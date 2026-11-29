import { beforeEach, describe, expect, it, vi } from "vitest";

const { getSessionMock, signInMock, signUpMock, createClientMock } = vi.hoisted(() => {
  const getSessionMock = vi.fn();
  const signInMock = vi.fn();
  const signUpMock = vi.fn();
  const createClientMock = vi.fn(() => ({
    auth: {
      getSession: getSessionMock,
      signInWithPassword: signInMock,
      signUp: signUpMock,
    },
  }));
  return { getSessionMock, signInMock, signUpMock, createClientMock };
});

vi.mock("@supabase/supabase-js", () => ({
  createClient: createClientMock,
}));

describe("browser Supabase client", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it("creates a configured official client with persistent, refreshable PKCE sessions", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://example-project.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "public-test-key");

    const { isSupabaseConfigured } = await import("./supabase");

    expect(isSupabaseConfigured).toBe(true);
    expect(createClientMock).toHaveBeenCalledWith(
      "https://example-project.supabase.co",
      "public-test-key",
      expect.objectContaining({
        auth: expect.objectContaining({
          autoRefreshToken: true,
          persistSession: true,
          detectSessionInUrl: true,
          flowType: "pkce",
        }),
      }),
    );
  });

  it("returns an actionable configuration state instead of crashing when env is missing", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "");

    const { isSupabaseConfigured, getSupabaseAccessToken } = await import("./supabase");

    expect(isSupabaseConfigured).toBe(false);
    expect(await getSupabaseAccessToken()).toBeNull();
  });

  it("retrieves the current refreshed access token through Supabase Auth", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://example-project.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "public-test-key");
    getSessionMock.mockResolvedValue({
      data: { session: { access_token: "refreshed-access-token" } },
      error: null,
    });

    const { getSupabaseAccessToken } = await import("./supabase");

    await expect(getSupabaseAccessToken()).resolves.toBe("refreshed-access-token");
    expect(getSessionMock).toHaveBeenCalledOnce();
  });

  it("does not forward a token when Supabase reports a session error", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://example-project.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "public-test-key");
    getSessionMock.mockResolvedValue({
      data: { session: null },
      error: new Error("session unavailable"),
    });

    const { getSupabaseAccessToken } = await import("./supabase");

    await expect(getSupabaseAccessToken()).resolves.toBeNull();
  });
});
