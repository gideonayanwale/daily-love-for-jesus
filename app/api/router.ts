import { authRouter } from "./auth-router";
import { createRouter, publicQuery } from "./middleware";
import { bibleRouter } from "./bibleRouter";
import { hymnsRouter } from "./hymnsRouter";
import { devotionalRouter } from "./devotionalRouter";
import { telegramRouter } from "./telegramRouter";
import { favoritesRouter } from "./favoritesRouter";
import { communityRouter } from "./communityRouter";
import { mediaRouter } from "./mediaRouter";
import { teacherAssignmentRouter } from "./teacherAssignmentRouter";
import { anonymousLogRouter } from "./anonymousLogRouter";
import { realtimeRouter } from "./realtimeRouter";
import { notificationsRouter } from "./notificationsRouter";

export const appRouter = createRouter({
  ping: publicQuery.query(() => ({ ok: true, ts: Date.now() })),
  auth: authRouter,
  bible: bibleRouter,
  hymns: hymnsRouter,
  devotional: devotionalRouter,
  telegram: telegramRouter,
  favorite: favoritesRouter,
  community: communityRouter,
  media: mediaRouter,
  teacherAssignment: teacherAssignmentRouter,
  anonymousLog: anonymousLogRouter,
  realtime: realtimeRouter,
  notifications: notificationsRouter,
});

export type AppRouter = typeof appRouter;
