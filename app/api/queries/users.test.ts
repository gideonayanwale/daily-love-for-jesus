import { beforeEach, describe, expect, it, vi } from "vitest";

const { getNeonDbMock, getSupabaseDbMock, eqMock, supabaseDb, neonDb } = vi.hoisted(() => {
  const supabaseDb = { insert: vi.fn(), select: vi.fn() };
  const neonDb = { insert: vi.fn() };
  return {
    getNeonDbMock: vi.fn(),
    getSupabaseDbMock: vi.fn(),
    eqMock: vi.fn((column: unknown, value: unknown) => ({ column, value })),
    supabaseDb,
    neonDb,
  };
});

vi.mock("drizzle-orm", () => ({
  eq: eqMock,
  sql: Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings: [...strings], values, op: "sql" }),
    { raw: vi.fn((value: string) => ({ raw: value })) },
  ),
  or: vi.fn((...conditions: unknown[]) => ({ conditions, op: "or" })),
}));
vi.mock("@db/schema", () => ({ users: {
  id: "users.id",
  email: "users.email",
  lastSignInAt: "users.last_sign_in_at",
  name: "users.name",
  avatar: "users.avatar",
  updatedAt: "users.updated_at",
} }));
vi.mock("./connection", () => ({
  getNeonDb: getNeonDbMock,
  getSupabaseDb: getSupabaseDbMock,
}));

import { upsertUser } from "./users";

const profile = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "member@example.test",
  name: "Test Member",
  avatar: null,
  role: "elevated_admin",
  updatedAt: new Date("2027-01-01T00:00:00.000Z"),
  lastSignInAt: null,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function configureDbMocks() {
  const supabaseReturning = vi.fn().mockResolvedValue([profile]);
  const supabaseConflict = vi.fn().mockReturnValue({ returning: supabaseReturning });
  const supabaseValues = vi.fn().mockReturnValue({ onConflictDoUpdate: supabaseConflict });
  supabaseDb.insert.mockReturnValue({ values: supabaseValues });

  const neonConflict = vi.fn().mockResolvedValue(undefined);
  const neonValues = vi.fn().mockReturnValue({ onConflictDoUpdate: neonConflict });
  neonDb.insert.mockReturnValue({ values: neonValues });

  getSupabaseDbMock.mockResolvedValue(supabaseDb);
  getNeonDbMock.mockResolvedValue(neonDb);

  return { supabaseReturning, supabaseConflict, supabaseValues, neonConflict, neonValues };
}

describe("upsertUser dual-database consistency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("awaits the Supabase account write before starting the Neon mirror", async () => {
    const accountWrite = deferred<typeof profile[]>();
    const returning = vi.fn(() => accountWrite.promise);
    const conflict = vi.fn().mockReturnValue({ returning });
    const values = vi.fn().mockReturnValue({ onConflictDoUpdate: conflict });
    supabaseDb.insert.mockReturnValue({ values });
    getSupabaseDbMock.mockResolvedValue(supabaseDb);
    getNeonDbMock.mockResolvedValue(neonDb);

    const neonConflict = vi.fn().mockResolvedValue(undefined);
    neonDb.insert.mockReturnValue({
      values: vi.fn().mockReturnValue({ onConflictDoUpdate: neonConflict }),
    });

    const operation = upsertUser(profile as never);
    await Promise.resolve();
    expect(getNeonDbMock).not.toHaveBeenCalled();

    accountWrite.resolve([profile]);
    await operation;

    expect(neonConflict).toHaveBeenCalledOnce();
  });

  it("waits for the Neon mirror before resolving the profile", async () => {
    const mirrorWrite = deferred<void>();
    const mocks = configureDbMocks();
    mocks.neonConflict.mockReturnValue(mirrorWrite.promise);

    let settled = false;
    const operation = upsertUser(profile as never).then((result) => {
      settled = true;
      return result;
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(settled).toBe(false);
    mirrorWrite.resolve();
    await expect(operation).resolves.toEqual(profile);
    expect(settled).toBe(true);
  });

  it("rejects when the configured Neon mirror fails", async () => {
    configureDbMocks();
    const mirrorError = new Error("Neon mirror unavailable");
    neonDb.insert.mockReturnValue({
      values: vi.fn().mockReturnValue({
        onConflictDoUpdate: vi.fn().mockRejectedValue(mirrorError),
      }),
    });

    await expect(upsertUser(profile as never)).rejects.toThrow("Neon mirror unavailable");
  });

  it("keeps Supabase fallback available when Neon is not configured", async () => {
    configureDbMocks();
    getNeonDbMock.mockResolvedValue(null);

    await expect(upsertUser(profile as never)).resolves.toEqual(profile);
    expect(neonDb.insert).not.toHaveBeenCalled();
  });

  it("does not overwrite a server-assigned role in either database", async () => {
    const mocks = configureDbMocks();

    await upsertUser(profile as never);

    expect(mocks.supabaseConflict).toHaveBeenCalledWith({
      target: "users.id",
      set: expect.not.objectContaining({ role: expect.anything() }),
      setWhere: expect.anything(),
    });
    expect(mocks.neonConflict).toHaveBeenCalledWith({
      target: "users.id",
      set: expect.not.objectContaining({ role: expect.anything() }),
      setWhere: expect.anything(),
    });
    expect(mocks.supabaseConflict).toHaveBeenCalledWith({
      target: "users.id",
      set: expect.not.objectContaining({ name: expect.anything(), avatar: expect.anything() }),
      setWhere: expect.anything(),
    });
    expect(mocks.supabaseConflict).toHaveBeenCalledWith({
      target: "users.id",
      set: expect.not.objectContaining({ lastSignInAt: expect.anything() }),
      setWhere: expect.anything(),
    });
    expect(mocks.neonConflict).toHaveBeenCalledWith({
      target: "users.id",
      set: expect.not.objectContaining({ lastSignInAt: expect.anything() }),
      setWhere: expect.anything(),
    });
  });

  it("repairs canonical name and avatar fields in Neon without changing Supabase profile fields", async () => {
    const mocks = configureDbMocks();
    const canonicalProfile = {
      ...profile,
      name: "Canonical Profile Name",
      avatar: "https://cdn.example.test/canonical-avatar.png",
    };
    mocks.supabaseReturning.mockResolvedValue([canonicalProfile]);

    await upsertUser(profile as never);

    expect(mocks.supabaseConflict).toHaveBeenCalledWith(expect.objectContaining({
      set: expect.not.objectContaining({ name: expect.anything(), avatar: expect.anything() }),
    }));
    expect(mocks.neonConflict).toHaveBeenCalledWith(expect.objectContaining({
      set: expect.objectContaining({
        name: canonicalProfile.name,
        avatar: canonicalProfile.avatar,
      }),
    }));
  });

  it("updates lastSignInAt only when given a trusted sign-in timestamp", async () => {
    const mocks = configureDbMocks();
    const lastSignInAt = new Date("2026-12-31T08:30:00.000Z");

    mocks.supabaseReturning.mockResolvedValue([{ ...profile, lastSignInAt }]);
    await upsertUser({ ...profile, lastSignInAt } as never);

    expect(mocks.supabaseConflict).toHaveBeenCalledWith({
      target: "users.id",
      set: expect.objectContaining({ lastSignInAt }),
      setWhere: expect.anything(),
    });
    expect(mocks.neonConflict).toHaveBeenCalledWith({
      target: "users.id",
      set: expect.objectContaining({ lastSignInAt }),
      setWhere: expect.anything(),
    });
  });

  it("reloads canonical Supabase state when the conditional upsert returns no row", async () => {
    const mocks = configureDbMocks();
    const canonicalProfile = {
      ...profile,
      name: "Profile edited concurrently",
      avatar: "https://cdn.example.test/concurrent-avatar.png",
      updatedAt: new Date("2027-01-02T11:00:00.000Z"),
    };
    mocks.supabaseReturning.mockResolvedValue([]);
    const limit = vi.fn().mockResolvedValue([canonicalProfile]);
    const where = vi.fn().mockReturnValue({ limit });
    const from = vi.fn().mockReturnValue({ where });
    supabaseDb.select.mockReturnValue({ from });

    await upsertUser({
      ...profile,
      name: "Stale request snapshot",
      updatedAt: new Date("2027-01-02T09:00:00.000Z"),
    } as never);

    expect(supabaseDb.select).toHaveBeenCalledOnce();
    expect(mocks.neonValues).toHaveBeenCalledWith(canonicalProfile);
  });

  it("guards Neon profile mirroring with the canonical Supabase update timestamp", async () => {
    const mocks = configureDbMocks();
    const canonicalProfile = {
      ...profile,
      name: "Newer canonical name",
      avatar: "https://cdn.example.test/newer-avatar.png",
      updatedAt: new Date("2027-01-02T10:00:00.000Z"),
    };
    mocks.supabaseReturning.mockResolvedValue([canonicalProfile]);

    await upsertUser({
      ...profile,
      name: "Stale request snapshot",
      updatedAt: new Date("2027-01-02T09:00:00.000Z"),
    } as never);

    expect(mocks.neonValues).toHaveBeenCalledWith(canonicalProfile);
    const mirrorOptions = mocks.neonConflict.mock.calls[0][0];
    expect(mirrorOptions.set).toEqual(expect.objectContaining({
      name: canonicalProfile.name,
      avatar: canonicalProfile.avatar,
      updatedAt: canonicalProfile.updatedAt,
    }));
    expect(mirrorOptions.setWhere).toEqual(expect.objectContaining({ op: "sql" }));
    expect(mirrorOptions.setWhere.values).toContain(canonicalProfile.updatedAt);
  });

  it("fails closed when the Supabase account database is unavailable", async () => {
    getSupabaseDbMock.mockResolvedValue(null);

    await expect(upsertUser(profile as never)).rejects.toThrow(
      "Supabase account database is unavailable.",
    );
    expect(getNeonDbMock).not.toHaveBeenCalled();
  });
});
