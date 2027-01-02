import { Injectable, Logger, Inject, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DatabaseService } from '../../database/database.service';
import { AuthService } from '../auth/auth.service';
import { BibleService } from '../bible/bible.service';
import { HymnsService } from '../hymns/hymns.service';
import { DevotionalsService } from '../devotionals/devotionals.service';
import { TelegramService } from '../telegram/telegram.service';
import { FavoritesService } from '../favorites/favorites.service';
import { CommunityService } from '../community/community.service';
import { buildAppRouter, AppRouter, TrpcContext } from './trpc.router';
import * as trpcExpress from '@trpc/server/adapters/express';
import { createClient } from '@supabase/supabase-js';
import * as cookie from 'cookie';
import * as schema from '@db/schema';
import { eq } from 'drizzle-orm';
import { Request, Response } from 'express';
import { createHmac } from 'node:crypto';

const anonymousVisitCache = new Map<string, number>();

@Injectable()
export class TrpcService {
  private readonly logger = new Logger(TrpcService.name);
  public appRouter: AppRouter;
  private supabaseAdmin: any;
  private supabaseRealtimeAdmin: any;
  private warnedMissingVisitorSecret = false;

  constructor(
    @Optional() @Inject(ConfigService) private configService: ConfigService,
    @Inject(DatabaseService) private readonly dbService: DatabaseService,
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(BibleService) private readonly bibleService: BibleService,
    @Inject(HymnsService) private readonly hymnsService: HymnsService,
    @Inject(DevotionalsService) private readonly devotionalsService: DevotionalsService,
    @Inject(TelegramService) private readonly telegramService: TelegramService,
    @Inject(FavoritesService) private readonly favoritesService: FavoritesService,
    @Inject(CommunityService) private readonly communityService: CommunityService,
  ) {
    if (!this.configService) {
      this.configService = new ConfigService();
    }

    this.appRouter = buildAppRouter(
      this.authService,
      this.bibleService,
      this.hymnsService,
      this.devotionalsService,
      this.telegramService,
      this.favoritesService,
      this.communityService,
      this.dbService,
      (payload) => this.publishNotificationBroadcast(payload),
    );

    const url =
      this.configService?.get<string>('supabase.url') ||
      process.env.SUPABASE_URL ||
      process.env.VITE_SUPABASE_URL;
    const serviceRoleKey = this.configService?.get<string>('supabase.serviceRoleKey') || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    const key =
      this.configService?.get<string>('supabase.serviceRoleKey') ||
      this.configService?.get<string>('supabase.anonKey') ||
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_ANON_KEY;

    if (url && key) {
      this.supabaseAdmin = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
    }
    if (url && serviceRoleKey) {
      this.supabaseRealtimeAdmin = createClient(url, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });
    }
  }

  async publishNotificationBroadcast(payload: { id: number; title: string; body: string; category: string; createdAt: string }): Promise<boolean> {
    if (!this.supabaseRealtimeAdmin) {
      this.logger.warn('Notification saved, but Realtime delivery is unavailable: SUPABASE_SERVICE_ROLE_KEY is not configured.');
      return false;
    }
    const channel = this.supabaseRealtimeAdmin.channel('notifications:all', { config: { private: true } });
    try {
      return await channel.send({ type: 'broadcast', event: 'notification_created', payload }) === 'ok';
    } catch (error) {
      this.logger.warn(`Notification Realtime broadcast failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      return false;
    } finally {
      await this.supabaseRealtimeAdmin.removeChannel(channel).catch(() => undefined);
    }
  }

  async createContext({ req, res }: { req: Request; res: Response }): Promise<TrpcContext> {
    let token: string | undefined;

    const authHeader = req.headers['authorization'] || req.headers['Authorization'];
    if (authHeader && typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
      token = authHeader.substring(7).trim();
    }

    if (!token && req.headers['cookie']) {
      const cookies = cookie.parse(req.headers['cookie']);
      token = cookies['sb-access-token'] || cookies['daily_love_token'];
    }

    let user: any = undefined;
    let userLoadedFromSupabase = false;
    let verifiedAuthUser: any = undefined;
    let authError = false;
    const credentialSupplied = Boolean(token);

    if (credentialSupplied && !this.supabaseAdmin) {
      authError = true;
    }

    if (token && this.supabaseAdmin) {
      try {
        const { data: { user: authUser }, error } = await this.supabaseAdmin.auth.getUser(token);
        if (error || !authUser?.id) {
          authError = true;
        }
        if (authUser?.id && !error) {
          verifiedAuthUser = authUser;
          const profileData = {
            id: authUser.id,
            email: authUser.email ?? null,
            name:
              authUser.user_metadata?.full_name ??
              authUser.user_metadata?.name ??
              authUser.email?.split('@')[0] ??
              'User',
            avatar: authUser.user_metadata?.avatar_url ?? null,
          };

          // Supabase owns account records. Never create a new account profile
          // in the content database (Neon), because that profile would not be
          // included in the Supabase -> Neon identity replication flow.
          try {
            const accountDb = this.dbService.getAccountDb();
            const rows = await accountDb
              .select()
              .from(schema.users)
              .where(eq(schema.users.id, authUser.id))
              .limit(1);
            user = rows[0];
            userLoadedFromSupabase = Boolean(user);

            if (!user) {
              const inserted = await accountDb
                .insert(schema.users)
                .values(profileData)
                .onConflictDoNothing({ target: schema.users.id })
                .returning();
              user = inserted[0] ?? (
                await accountDb
                  .select()
                  .from(schema.users)
                  .where(eq(schema.users.id, authUser.id))
                  .limit(1)
              )[0];
              userLoadedFromSupabase = Boolean(user);
            }
          } catch (accountDbError) {
            this.logger.warn(
              `Supabase account database profile lookup/provisioning failed: ${accountDbError instanceof Error ? accountDbError.message : 'unknown error'}`,
            );
          }

          // If direct PostgreSQL connectivity is unavailable, use the
          // Supabase service-role REST API over HTTPS to create/read the row.
          // Insert-only semantics preserve an existing server-assigned role.
          if (!user && this.supabaseAdmin) {
            const { error: insertError } = await this.supabaseAdmin
              .from('users')
              .insert(profileData);
            if (insertError && insertError.code !== '23505') {
              this.logger.warn(`Supabase profile REST insert failed: ${insertError.message}`);
            }
            const { data: profile, error: profileError } = await this.supabaseAdmin
              .from('users')
              .select('*')
              .eq('id', authUser.id)
              .maybeSingle();
            if (profileError) {
              this.logger.warn(`Supabase profile REST lookup failed: ${profileError.message}`);
            } else {
              user = profile ?? undefined;
              userLoadedFromSupabase = Boolean(user);
            }
          }

          // Neon may serve an already-replicated profile during a Supabase
          // outage, but it is read-only here: it is never a second account
          // creation authority.
          if (!user) {
            const neonDb = this.dbService.getNeonDb();
            if (neonDb) {
              const replica = await neonDb
                .select()
                .from(schema.users)
                .where(eq(schema.users.id, authUser.id))
                .limit(1);
              // Neon is a read-only profile replica. If Supabase account
              // authority is unavailable, fail closed for all assigned roles.
              user = replica[0] ? { ...replica[0], role: 'user' } : undefined;
            }
          }

          if (!user) {
            throw new Error('Verified Supabase user has no application profile in Supabase or the Neon replica.');
          }
        }
      } catch (err: any) {
        authError = true;
        this.logger.warn(`tRPC auth error: ${err.message}`);
      }
    }

    if (!user && !authError && req.method === 'GET') {
      this.trackAnonymousVisit(req);
    }

    let isSuperAdmin = false;
    if (user && userLoadedFromSupabase && verifiedAuthUser?.id && !authError && this.supabaseAdmin) {
      const { data: settings, error: settingsError } = await this.supabaseAdmin
        .from('platform_admin_settings')
        .select('super_admin_user_id')
        .eq('id', 'primary')
        .maybeSingle();
      if (settingsError) {
        this.logger.warn(`Platform admin settings lookup failed: ${settingsError.message}`);
      } else {
        isSuperAdmin = settings?.super_admin_user_id === verifiedAuthUser.id;
      }
    }
    return { req, res, user, isSuperAdmin, authError };
  }

  private trackAnonymousVisit(req: Request): void {
    if (req.headers['x-analytics-consent'] !== 'granted') return;
    const rawSessionId = req.headers['x-anonymous-session'];
    const sessionId = typeof rawSessionId === 'string' && /^[0-9a-f-]{36}$/i.test(rawSessionId)
      ? rawSessionId
      : null;
    if (!sessionId) return;

    const rawClientPath = req.headers['x-client-path'];
    const candidate = typeof rawClientPath === 'string' ? rawClientPath.split('?')[0] : '';
    const pagePath = /^\/[a-zA-Z0-9/_-]{0,99}$/.test(candidate) ? candidate : '';
    if (!pagePath || pagePath.startsWith('/api/') || pagePath.startsWith('/assets/')) return;

    const ip = req.ip || req.socket.remoteAddress;
    if (!ip) return;

    const now = Date.now();
    const cacheKey = `${sessionId}:${pagePath}`;
    const lastLogged = anonymousVisitCache.get(cacheKey) ?? 0;
    if (now - lastLogged < 60_000) return;
    anonymousVisitCache.set(cacheKey, now);
    if (anonymousVisitCache.size > 5000) {
      for (const [key, timestamp] of anonymousVisitCache) {
        if (now - timestamp > 60_000) anonymousVisitCache.delete(key);
      }
    }

    const appSecret = this.configService?.get<string>('security.appSecret');
    if (!appSecret && !this.warnedMissingVisitorSecret) {
      this.warnedMissingVisitorSecret = true;
      this.logger.warn('APP_SECRET is not configured; anonymous visits will be recorded without a pseudonymous IP identifier.');
    }
    const visitorHash = appSecret
      ? createHmac('sha256', appSecret).update(ip).digest('hex').slice(0, 40)
      : null;
    const userAgent = req.headers['user-agent']?.slice(0, 512) ?? null;

    void this.dbService.getDb()
      .insert(schema.auditLogs)
      .values({
        action: 'anonymous_visit',
        resourceType: 'page',
        resourceId: pagePath,
        actorId: null,
        ipAddress: visitorHash,
        userAgent,
        metadata: { method: 'GET', timestamp: new Date(now).toISOString(), sessionId, consentVersion: 'v1' },
      })
      .catch((error: unknown) => {
        this.logger.warn(`Anonymous visitor tracking failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      });
  }

  getExpressMiddleware() {
    return trpcExpress.createExpressMiddleware({
      router: this.appRouter,
      createContext: (opts) => this.createContext(opts),
    });
  }
}
