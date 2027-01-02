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
import { isConfiguredSuperAdmin } from './super-admin-identity';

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
      request.isSuperAdmin = false;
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

        if (!appUser) {
          const inserted = await accountDb
            .insert(schema.users)
            .values(insertData)
            .onConflictDoNothing({ target: schema.users.id })
            .returning();
          appUser = inserted[0] ?? (
            await accountDb.select().from(schema.users).where(eq(schema.users.id, authUser.id)).limit(1)
          )[0];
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

      // The DB-backed owner is authoritative after the first handover. The
      // environment identity remains only as a verified bootstrap fallback.
      let databaseSuperAdminId: string | null = null;
      let authorityRead = false;
      try {
        const accountDb = this.dbService?.getAccountDb();
        if (!accountDb) throw new Error('Supabase account database is unavailable.');
        const settings = await accountDb
          .select({ superAdminUserId: schema.platformAdminSettings.superAdminUserId })
          .from(schema.platformAdminSettings)
          .where(eq(schema.platformAdminSettings.id, 'primary'))
          .limit(1);
        authorityRead = true;
        databaseSuperAdminId = settings[0]?.superAdminUserId ?? null;
      } catch (settingError) {
        try {
          const supabase = this.getSupabaseAdmin();
          if (!supabase) throw new Error('Supabase service client is unavailable.');
          const { data, error } = await supabase
            .from('platform_admin_settings')
            .select('super_admin_user_id')
            .eq('id', 'primary')
            .maybeSingle();
          if (error && error.code !== '42P01' && error.code !== 'PGRST205') throw error;
          authorityRead = true;
          databaseSuperAdminId = data?.super_admin_user_id ?? null;
        } catch (restError) {
          this.logger.error(`Database Super Admin authority could not be verified: ${restError instanceof Error ? restError.message : 'unknown error'}`);
          throw new UnauthorizedException('Platform authority could not be verified.');
        }
      }
      request.isSuperAdmin = authorityRead && databaseSuperAdminId
        ? authUser.id === databaseSuperAdminId
        : authorityRead && isConfiguredSuperAdmin(
            { id: authUser.id, email: appUser.email ?? authUser.email },
            {
              userId: this.configService?.get<string>('security.adminUserId') || process.env.ADMIN_USER_ID,
              email: this.configService?.get<string>('security.adminEmail') || process.env.ADMIN_EMAIL,
            },
          );

      // Role is read only from the server-controlled application profile.
      // Sign-in never promotes, demotes, or overwrites an existing role.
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
