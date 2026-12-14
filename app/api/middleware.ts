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
    const allowed = Boolean(ctx.user) && (((roles.includes('superadmin') || roles.includes('admin')) && ctx.isSuperAdmin === true) || (roles.includes('elevated_admin') && ctx.user?.role === 'elevated_admin'));
    if (!allowed) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: ErrorMessages.insufficientRole,
      });
    }
    return next({ ctx: { ...ctx, user: ctx.user } });
  });
}

export const authedQuery = t.procedure.use(requireAuth);

// Elevated Admin and Super Admin can use platform operational tools.
export const adminQuery = authedQuery.use(requireRoles(["elevated_admin", "superadmin"]));
export const elevatedAdminQuery = authedQuery.use(requireRoles(["elevated_admin", "superadmin"]));
export const superAdminQuery = authedQuery.use(requireRoles(["superadmin"]));
export const strictAdminQuery = authedQuery.use(requireRoles(["superadmin"]));
