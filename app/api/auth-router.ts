import { z } from "zod";
import * as cookie from "cookie";
import { eq } from "drizzle-orm";
import { createRouter, authedQuery, superAdminQuery } from "./middleware";
import { upsertUser } from "./queries/users";
import { getNeonDb, getSupabaseDb } from "./queries/connection";
import * as schema from "@db/schema";
import { TRPCError } from "@trpc/server";

export const authRouter = createRouter({
  me: authedQuery.query((opts) => ({ ...opts.ctx.user, isSuperAdmin: opts.ctx.isSuperAdmin === true })),

  updateProfile: authedQuery
    .input(
      z.object({
        name: z.string().trim().min(1).max(255).optional(),
        avatar: z.string().url().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const updated = await upsertUser({
        id: ctx.user.id,
        email: ctx.user.email,
        name: input.name ?? ctx.user.name,
        avatar: input.avatar ?? ctx.user.avatar,
        role: ctx.user.role,
      });
      return updated ?? ctx.user;
    }),

  logout: authedQuery.mutation(async ({ ctx }) => {
    for (const name of ["sb-access-token", "daily_love_token"]) {
      ctx.resHeaders.append(
        "set-cookie",
        cookie.serialize(name, "", { path: "/", maxAge: 0, httpOnly: true, sameSite: "lax", secure: true }),
      );
    }
    return { success: true };
  }),

  promoteToElevatedAdmin: superAdminQuery
    .input(z.object({ userId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      if (input.userId === ctx.user.id || input.userId === process.env.ADMIN_USER_ID) {
        throw new TRPCError({ code: "FORBIDDEN", message: "The Super Admin account cannot be changed through this operation." });
      }
      const db = await getSupabaseDb();
      if (!db) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Supabase account database is unavailable." });
      }
      const secondaryDb = await getNeonDb();
      const existing = await db
        .select({ role: schema.users.role })
        .from(schema.users)
        .where(eq(schema.users.id, input.userId))
        .limit(1);
      if (!existing.length) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Target user not found." });
      }
      if (!["user", "elevated_admin"].includes(existing[0].role)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "This account's platform role cannot be changed through this operation." });
      }
      const updated = await db
        .update(schema.users)
        .set({ role: "elevated_admin", updatedAt: new Date() })
        .where(eq(schema.users.id, input.userId))
        .returning({ id: schema.users.id, role: schema.users.role });
      await db.insert(schema.auditLogs).values({
        actorId: ctx.user.id,
        action: "promote_elevated_admin",
        resourceType: "user",
        resourceId: input.userId,
        metadata: { previousRole: existing[0].role, targetRole: "elevated_admin" },
        occurredAt: new Date(),
      });
      if (secondaryDb && secondaryDb !== db) {
        await secondaryDb
          .update(schema.users)
          .set({ role: "elevated_admin", updatedAt: new Date() })
          .where(eq(schema.users.id, input.userId));
      }
      return { success: true, user: updated[0] };
    }),
});
