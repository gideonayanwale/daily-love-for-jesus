import { createRealtime } from "@neon/realtime/server";
import { drizzleAdapter } from "@neon/realtime-drizzle";
import { eq, sql } from "drizzle-orm";
import { createRouter, publicQuery } from "./middleware";
import { getNeonDb } from "./lib/db";
import { realtimeChangeClock } from "@db/schema";

let realtimeServer: ReturnType<typeof createRealtime> | null = null;

function getRealtimeServer() {
  const secret = process.env.NEON_REALTIME_SECRET?.trim();
  if (!secret) return null;
  if (!realtimeServer) {
    realtimeServer = createRealtime({
      secret,
      db: process.env.NEON_DATABASE_NAME || "neondb",
      adapter: drizzleAdapter(),
    });
  }
  return realtimeServer;
}

/**
 * Issues a short-lived capability for one metadata-only row. The clock contains
 * no user, content, reading, community, or message data. Every application
 * query still runs through the existing authenticated API and its access rules.
 */
export const realtimeRouter = createRouter({
  changeClock: publicQuery.query(async () => {
    const db = await getNeonDb();
    const realtime = getRealtimeServer();
    if (!db || !realtime) return null;

    const query = db
      .select({
        id: realtimeChangeClock.id,
        version: sql<string>\`${realtimeChangeClock.version}::text\`.as("version"),
      })
      .from(realtimeChangeClock)
      .where(eq(realtimeChangeClock.id, "all"));

    const sealedQuery = await realtime.query(query).seal();
    return { query: sealedQuery };
  }),
});
