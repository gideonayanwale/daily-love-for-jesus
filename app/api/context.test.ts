import { beforeEach, describe, expect, it, vi } from "vitest";

const { getUserMock, findUserByIdMock, upsertUserMock, getSupabaseDbMock, settingRowsMock } = vi.hoisted(() => ({
  getUserMock: vi.fn(),
  findUserByIdMock: vi.fn(),
  upsertUserMock: vi.fn(),
  getSupabaseDbMock: vi.fn(),
  settingRowsMock: vi.fn(),
}));

vi.mock("./lib/supabase", () => ({
  supabaseAdmin: { getUser: getUserMock },
}));

vi.mock("./queries/users", () => ({
  findUserById: findUserByIdMock,
  upsertUser: upsertUserMock,
}));

vi.mock("./queries/connection", () => ({
  getSupabaseDb: getSupabaseDbMock,
}));

import { createContext } from "./context";

const makeRequest = (authorization?: string) =>
  new Request("https://example.test/api/trpc/auth.me", {
    headers: authorization ? { authorization } : undefined,
  });

const makeProfile = (role = "user") => ({
  id: "11111111-1111-4111-8111-111111111111",
  email: "member@example.test",
  name: "Test Member",
  avatar: null,
  role,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  lastSignInAt: new Date("2026-01-01T00:00:00.000Z"),
});

const makeContext = (authorization?: string) =>
  createContext({
    req: makeRequest(authorization),
    resHeaders: new Headers(),
  } as never);

describe("authenticated profile provisioning", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    settingRowsMock.mockResolvedValue([]);
    getSupabaseDbMock.mockResolvedValue({
      select: () => ({
        from: () => ({
          where: () => ({ limit: settingRowsMock }),
        }),
      }),
    });
  });

  it("creates a least-privileged profile for a valid first-time signup", async () => {
    const profile = makeProfile();
    getUserMock.mockResolvedValue({
      id: profile.id,
      email: profile.email,
      user_metadata: { full_name: profile.name },
    });
    findUserByIdMock.mockResolvedValue(undefined);
    upsertUserMock.mockResolvedValue(profile);

    const context = await makeContext("Bearer valid-access-token");

    expect(context.user).toEqual(profile);
    expect(context.authError).toBe(false);
    expect(upsertUserMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: profile.id,
        email: profile.email,
        name: profile.name,
        role: "user",
      }),
    );
  });

  it("preserves an existing server-assigned elevated role", async () => {
    const profile = makeProfile("elevated_admin");
    getUserMock.mockResolvedValue({
      id: profile.id,
      email: profile.email,
      user_metadata: { full_name: profile.name },
    });
    findUserByIdMock.mockResolvedValue(profile);

    const context = await makeContext("Bearer valid-access-token");

    expect(context.user?.role).toBe("elevated_admin");
    expect(upsertUserMock).not.toHaveBeenCalled();
  });

  it("derives Super Admin status only from the verified Supabase UUID and email pair", async () => {
    const profile = makeProfile("user");
    vi.stubEnv("ADMIN_USER_ID", profile.id);
    vi.stubEnv("ADMIN_EMAIL", profile.email);
    getUserMock.mockResolvedValue({
      id: profile.id,
      email: profile.email,
      user_metadata: { full_name: profile.name, role: "superadmin", isSuperAdmin: true },
    });
    findUserByIdMock.mockResolvedValue(profile);

    const context = await makeContext("Bearer valid-access-token");

    expect(context.isSuperAdmin).toBe(true);
    expect(context.user?.role).toBe("user");
  });

  it("uses the database-backed Super Admin setting after authority has been transferred", async () => {
    const profile = makeProfile("user");
    vi.stubEnv("ADMIN_USER_ID", profile.id);
    vi.stubEnv("ADMIN_EMAIL", profile.email);
    getUserMock.mockResolvedValue({
      id: profile.id,
      email: profile.email,
      user_metadata: {},
    });
    findUserByIdMock.mockResolvedValue(profile);
    settingRowsMock.mockResolvedValue([{ superAdminUserId: "22222222-2222-4222-8222-222222222222" }]);

    const context = await makeContext("Bearer valid-access-token");

    expect(context.isSuperAdmin).toBe(false);
    expect(context.authError).toBe(false);
  });

  it("preserves a verified ordinary session when the platform authority lookup is unavailable", async () => {
    const profile = makeProfile("user");
    getUserMock.mockResolvedValue({
      id: profile.id,
      email: profile.email,
      user_metadata: {},
    });
    findUserByIdMock.mockResolvedValue(profile);
    getSupabaseDbMock.mockRejectedValue(new Error("platform settings database unavailable"));

    const context = await makeContext("Bearer valid-access-token");

    expect(context.user).toEqual(profile);
    expect(context.authError).toBe(false);
    expect(context.isSuperAdmin).toBe(false);
  });

  it("rejects Super Admin when the verified email does not match the configured account", async () => {
    const profile = makeProfile("user");
    vi.stubEnv("ADMIN_USER_ID", profile.id);
    vi.stubEnv("ADMIN_EMAIL", "different@example.test");
    getUserMock.mockResolvedValue({
      id: profile.id,
      email: profile.email,
      user_metadata: { role: "superadmin", isSuperAdmin: true },
    });
    findUserByIdMock.mockResolvedValue(profile);

    const context = await makeContext("Bearer valid-access-token");

    expect(context.isSuperAdmin).toBe(false);
  });

  it("does not grant Super Admin from profile or user metadata without ADMIN_USER_ID", async () => {
    const profile = makeProfile("superadmin");
    getUserMock.mockResolvedValue({
      id: profile.id,
      email: profile.email,
      user_metadata: { role: "superadmin", isSuperAdmin: true },
    });
    findUserByIdMock.mockResolvedValue(profile);

    const context = await makeContext("Bearer valid-access-token");

    expect(context.isSuperAdmin).toBe(false);
  });

  it("rejects a supplied invalid token instead of treating it as a guest", async () => {
    getUserMock.mockResolvedValue(null);

    const context = await makeContext("Bearer expired-or-invalid-token");

    expect(context.user).toBeUndefined();
    expect(context.authError).toBe(true);
    expect(upsertUserMock).not.toHaveBeenCalled();
  });

  it("allows a genuinely anonymous request without provisioning a profile", async () => {
    const context = await makeContext();

    expect(context.user).toBeUndefined();
    expect(context.authError).toBe(false);
    expect(getUserMock).not.toHaveBeenCalled();
    expect(upsertUserMock).not.toHaveBeenCalled();
  });

  it("fails closed when profile provisioning fails", async () => {
    getUserMock.mockResolvedValue({
      id: "11111111-1111-4111-8111-111111111111",
      email: "member@example.test",
      user_metadata: { full_name: "Test Member" },
    });
    findUserByIdMock.mockResolvedValue(undefined);
    upsertUserMock.mockRejectedValue(new Error("database unavailable"));

    const context = await makeContext("Bearer valid-access-token");

    expect(context.user).toBeUndefined();
    expect(context.authError).toBe(true);
  });
});
