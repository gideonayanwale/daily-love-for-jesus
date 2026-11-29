import { ErrorMessages } from "@contracts/constants";
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
});

export const createRouter = t.router;
const rejectInvalidCredential = t.middleware(async ({ ctx, next }) => {
  if (ctx.authError) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Invalid or expired authentication token",
    });
  }
  return next();
});

export const publicQuery = t.procedure.use(rejectInvalidCredential);

const requireAuth = t.middleware(async ({ ctx, next }) => {
  if (!ctx.user) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: ErrorMessages.unauthenticated,
    });
  }
  return next({ ctx: { ...ctx, user: ctx.user } });
});

function requireRoles(roles: string[]) {
  return t.middleware(async ({ ctx, next }) => {
    if (!ctx.user || !roles.includes(ctx.user.role)) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: ErrorMessages.insufficientRole,
      });
    }
    return next({ ctx: { ...ctx, user: ctx.user } });
  });
}

export const authedQuery = t.procedure.use(requireAuth);

// Legacy admin procedures can still serve the established admin tiers.
export const adminQuery = authedQuery.use(
  requireRoles(["admin", "elevated_admin", "superadmin"]),
);

// Legacy admins, elevated admins, and superadmins retain access to platform operations.
export const elevatedAdminQuery = authedQuery.use(
  requireRoles(["admin", "elevated_admin", "superadmin"]),
);

// Only the highest platform authority may appoint elevated administrators.
export const superAdminQuery = authedQuery.use(requireRoles(["superadmin"]));

// Kept for existing audit/visitor-log procedures whose policy is admin + superadmin.
export const strictAdminQuery = authedQuery.use(
  requireRoles(["admin", "superadmin"]),
);
