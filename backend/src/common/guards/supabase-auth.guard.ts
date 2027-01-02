import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  Logger,
  Inject,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { DatabaseService } from '../../database/database.service';
import { createClient } from '@supabase/supabase-js';
import * as cookie from 'cookie';
import * as schema from '@db/schema';
import { eq } from 'drizzle-orm';

@Injectable()
export class SupabaseAuthGuard implements CanActivate {
  private readonly logger = new Logger(SupabaseAuthGuard.name);
  private supabaseAdmin: any = undefined;

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Optional() @Inject(ConfigService) private readonly configService?: ConfigService,
    @Optional() @Inject(DatabaseService) private readonly dbService?: DatabaseService,
  ) {}

  private getSupabaseAdmin() {
    if (this.supabaseAdmin !== undefined) return this.supabaseAdmin;

    const url =
      this.configService?.get<string>('supabase.url') ||
      process.env.SUPABASE_URL ||
      process.env.VITE_SUPABASE_URL ||
      '';
    const key =
      this.configService?.get<string>('supabase.serviceRoleKey') ||
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      this.configService?.get<string>('supabase.anonKey') ||
      process.env.SUPABASE_ANON_KEY ||
      process.env.VITE_SUPABASE_ANON_KEY ||
      '';

    if (!url || !key) {
      this.supabaseAdmin = null;
      return this.supabaseAdmin;
    }

    try {
      this.supabaseAdmin = createClient(url, key, {
        auth: { autoRefreshToken: false, persistSession: false },
      });
    } catch (error: any) {
      this.logger.error(`Failed to initialize Supabase auth client: ${error.message}`);
      this.supabaseAdmin = null;
    }
    return this.supabaseAdmin;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const request = context.switchToHttp().getRequest();
    const token = this.extractToken(request);

    // Public routes allow genuinely anonymous requests. A supplied but invalid
    // credential must never be silently downgraded to anonymous access.
    if (!token) {
      if (isPublic) return true;
      throw new UnauthorizedException('Authentication required to access this resource');
    }

    try {
      const supabase = this.getSupabaseAdmin();
      if (!supabase) {
        throw new UnauthorizedException('Authentication service is not configured.');
      }

      const { data, error } = await supabase.auth.getUser(token);
      if (error || !data?.user?.id) {
        throw new UnauthorizedException('Invalid or expired authentication token');
      }

      const authUser = data.user;
      const insertData = {
        id: authUser.id,
        email: authUser.email ?? null,
        name:
          authUser.user_metadata?.full_name ??
          authUser.user_metadata?.name ??
          authUser.email?.split('@')[0] ??
          'Believer',
        avatar: authUser.user_metadata?.avatar_url ?? null,
        createdAt: new Date(),
        updatedAt: new Date(),
        lastSignInAt: new Date(),
      };

      let appUser: typeof schema.users.$inferSelect | undefined;
      let appUserFromSupabase = false;
      try {
        // Account identity and profile writes belong to Supabase, not the
        // currently selected public-content database.
        const accountDb = this.dbService?.getAccountDb();
        if (!accountDb) throw new Error('Supabase account database is not configured.');
        const existing = await accountDb
          .select()
          .from(schema.users)
          .where(eq(schema.users.id, authUser.id))
          .limit(1);
        appUser = existing[0];
        appUserFromSupabase = Boolean(appUser);

        if (!appUser) {
          const inserted = await accountDb
            .insert(schema.users)
            .values(insertData)
            .onConflictDoNothing({ target: schema.users.id })
            .returning();
          appUser = inserted[0] ?? (
            await accountDb.select().from(schema.users).where(eq(schema.users.id, authUser.id)).limit(1)
          )[0];
          appUserFromSupabase = Boolean(appUser);
        }
      } catch (accountDbError) {
        this.logger.warn(
          `Supabase account profile lookup/provisioning failed: ${accountDbError instanceof Error ? accountDbError.message : 'unknown error'}`,
        );
      }

      // The service-role REST API provides an HTTPS fallback when the direct
      // Supabase PostgreSQL connection is unreachable. Insert-only behavior
      // never overwrites a server-assigned role.
      if (!appUser && this.getSupabaseAdmin()) {
        const supabase = this.getSupabaseAdmin();
        const { error: insertError } = await supabase.from('users').insert({
          id: insertData.id,
          email: insertData.email,
          name: insertData.name,
          avatar: insertData.avatar,
        });
        if (insertError && insertError.code !== '23505') {
          this.logger.warn(`Supabase profile REST insert failed: ${insertError.message}`);
        }
        const { data: profile, error: profileError } = await supabase
          .from('users').select('*').eq('id', authUser.id).maybeSingle();
        if (profileError) {
          this.logger.warn(`Supabase profile REST lookup failed: ${profileError.message}`);
        } else {
          appUser = profile ?? undefined;
          appUserFromSupabase = Boolean(appUser);
        }
      }

      // Neon is a read-only profile replica fallback, never a second place
      // where a new account record is created.
      if (!appUser) {
        const neonDb = this.dbService?.getNeonDb();
        if (neonDb) {
          const replica = await neonDb
            .select()
            .from(schema.users)
            .where(eq(schema.users.id, authUser.id))
            .limit(1);
          // Neon is a read-only identity replica. Never trust its potentially
          // stale platform role when the Supabase account source is unavailable.
          appUser = replica[0] ? { ...replica[0], role: 'user' } : undefined;
        }
      }

      if (!appUser) {
        throw new UnauthorizedException('User profile could not be loaded from Supabase or its Neon replica.');
      }

      // The database's single authority pointer decides Super Admin access.
      // A stale environment variable or Neon profile must never preserve it.
      request.isSuperAdmin = false;
      if (appUserFromSupabase && this.getSupabaseAdmin()) {
        const { data: settings, error: settingsError } = await this.getSupabaseAdmin()
          .from('platform_admin_settings')
          .select('super_admin_user_id')
          .eq('id', 'primary')
          .maybeSingle();
        if (settingsError) {
          this.logger.warn(`Platform admin settings lookup failed: ${settingsError.message}`);
        } else {
          request.isSuperAdmin = settings?.super_admin_user_id === authUser.id;
        }
      }
      request.user = appUser;
      return true;
    } catch (error: any) {
      if (error instanceof UnauthorizedException) throw error;
      this.logger.error(`SupabaseAuthGuard verification failed: ${error.message}`);
      throw new UnauthorizedException('Authentication verification failed');
    }
  }

  private extractToken(request: any): string | undefined {
    const authHeader = request.headers['authorization'] || request.headers['Authorization'];
    if (authHeader && typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
      return authHeader.substring(7).trim() || undefined;
    }

    const rawCookies = request.headers['cookie'];
    if (rawCookies && typeof rawCookies === 'string') {
      const parsed = cookie.parse(rawCookies);
      return parsed['sb-access-token'] || parsed['daily_love_token'] || undefined;
    }
    return undefined;
  }
}
