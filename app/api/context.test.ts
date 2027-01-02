import { beforeEach, describe, expect, it, vi } from "vitest";

const { getUserMock, findUserByIdMock, upsertUserMock, getPlatformRoleMock } = vi.hoisted(() => ({
  getUserMock: vi.fn(),
  findUserByIdMock: vi.fn(),
  upsertUserMock: vi.fn(),
  getPlatformRoleMock: vi.fn(),
}));

vi.mock("./lib/supabase", () => ({
  supabaseAdmin: { getUser: getUserMock },
}));

vi.mock("./queries/users", () => ({
  findUserById: findUserByIdMock,
  upsertUser: upsertUserMock,
}));

vi.mock("./lib/admin-ring", () => ({
  getPlatformRole: getPlatformRoleMock,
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
    getPlatformRoleMock.mockResolvedValue("user");
  });

  it("creates a least-privileged profile for a valid first-time signup", async () => {
    const profile = makeProfile();
    getUserMock.mockResolvedValue({
      id: profile.id,
      email: profile.email,
      last_sign_in_at: "2026-12-31T08:30:00.000Z",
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
        lastSignInAt: new Date("2026-12-31T08:30:00.000Z"),
      }),
    );
  });

  it("preserves edited profile fields over stale Supabase auth metadata", async () => {
    const profile = {
      ...makeProfile(),
      name: "Edited In App",
      avatar: "https://cdn.example.test/edited-avatar.png",
    };
    getUserMock.mockResolvedValue({
      id: profile.id,
      email: profile.email,
      user_metadata: {
        full_name: "Old Auth Metadata Name",
        avatar_url: "https://cdn.example.test/old-avatar.png",
      },
    });
    findUserByIdMock.mockResolvedValue(profile);
    upsertUserMock.mockResolvedValue(profile);

    await makeContext("Bearer valid-access-token");

    expect(upsertUserMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: profile.id,
        name: "Edited In App",
        avatar: "https://cdn.example.test/edited-avatar.png",
      }),
    );
  });

  it("does not rewrite an unchanged sign-in timestamp on routine requests", async () => {
    const profile = makeProfile();
    getUserMock.mockResolvedValue({
      id: profile.id,
      email: profile.email,
      last_sign_in_at: "2026-01-01T00:00:00.000Z",
      user_metadata: { full_name: profile.name },
    });
    findUserByIdMock.mockResolvedValue(profile);
    upsertUserMock.mockResolvedValue(profile);

    await makeContext("Bearer valid-access-token");

    expect(upsertUserMock).toHaveBeenCalledWith(
      expect.not.objectContaining({ lastSignInAt: expect.anything() }),
    );
  });

  it("keeps the existing authenticated profile when unchanged upsert skips its UPDATE", async () => {
    const profile = makeProfile();
    getUserMock.mockResolvedValue({
      id: profile.id,
      email: profile.email,
      last_sign_in_at: "2026-01-01T00:00:00.000Z",
      user_metadata: { full_name: profile.name },
    });
    findUserByIdMock.mockResolvedValue(profile);
    // ON CONFLICT DO UPDATE ... WHERE false returns no row when nothing changed.
    upsertUserMock.mockResolvedValue(undefined);

    const context = await makeContext("Bearer valid-access-token");

    expect(context.user).toEqual(profile);
    expect(context.authError).toBe(false);
  });

  it("reloads a concurrently-created profile when a conditional upsert returns no row", async () => {
    const profile = makeProfile();
    getUserMock.mockResolvedValue({
      id: profile.id,
      email: profile.email,
      user_metadata: { full_name: profile.name },
    });
    findUserByIdMock.mockResolvedValueOnce(undefined).mockResolvedValueOnce(profile);
    upsertUserMock.mockResolvedValue(undefined);

    const context = await makeContext("Bearer valid-access-token");

    expect(findUserByIdMock).toHaveBeenCalledTimes(2);
    expect(context.user).toEqual(profile);
    expect(context.authError).toBe(false);
  });

  it("does not invent a sign-in timestamp when Supabase omits it", async () => {
    const profile = makeProfile();
    getUserMock.mockResolvedValue({
      id: profile.id,
      email: profile.email,
      user_metadata: { full_name: profile.name },
    });
    findUserByIdMock.mockResolvedValue(profile);
    upsertUserMock.mockResolvedValue(profile);

    await makeContext("Bearer valid-access-token");

    expect(upsertUserMock).toHaveBeenCalledWith(
      expect.not.objectContaining({ lastSignInAt: expect.anything() }),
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
    upsertUserMock.mockResolvedValue(profile);

    const context = await makeContext("Bearer valid-access-token");

    expect(context.user?.role).toBe("elevated_admin");
    expect(upsertUserMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: profile.id, role: "elevated_admin" }),
    );
  });

  it("derives Super Admin status from the active platform settings authority pointer", async () => {
    const profile = makeProfile("user");
    vi.stubEnv("ADMIN_USER_ID", "99999999-9999-4999-8999-999999999999");
    vi.stubEnv("ADMIN_EMAIL", "stale-admin@example.test");
    getPlatformRoleMock.mockResolvedValue("superadmin");
    getUserMock.mockResolvedValue({
      id: profile.id,
      email: profile.email,
      user_metadata: { full_name: profile.name, role: "superadmin", isSuperAdmin: true },
    });
    findUserByIdMock.mockResolvedValue(profile);
    upsertUserMock.mockResolvedValue(profile);

    const context = await makeContext("Bearer valid-access-token");

    expect(getPlatformRoleMock).toHaveBeenCalledWith(profile.id, "user");
    expect(context.isSuperAdmin).toBe(true);
    expect(context.user?.role).toBe("user");
  });

  it("denies Super Admin when the active platform settings pointer names another account", async () => {
    const profile = makeProfile("user");
    getPlatformRoleMock.mockResolvedValue("user");
    getUserMock.mockResolvedValue({
      id: profile.id,
      email: profile.email,
      user_metadata: { role: "superadmin", isSuperAdmin: true },
    });
    findUserByIdMock.mockResolvedValue(profile);
    upsertUserMock.mockResolvedValue(profile);

    const context = await makeContext("Bearer valid-access-token");

    expect(context.isSuperAdmin).toBe(false);
  });

  it("does not grant Super Admin from profile or user metadata without the authority pointer", async () => {
    const profile = makeProfile("superadmin");
    getUserMock.mockResolvedValue({
      id: profile.id,
      email: profile.email,
      user_metadata: { role: "superadmin", isSuperAdmin: true },
    });
    findUserByIdMock.mockResolvedValue(profile);
    upsertUserMock.mockResolvedValue(profile);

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
