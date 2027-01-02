import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../../database/database.service';
import * as schema from '@db/schema';
import { eq } from 'drizzle-orm';

export interface UpdateProfileDto {
  name?: string;
  avatar?: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(private readonly dbService: DatabaseService) {}

  async getMe(user: any) {
    if (!user?.id) return null;
    try {
      const rows = await this.dbService.getAccountDb()
        .select().from(schema.users).where(eq(schema.users.id, user.id)).limit(1);
      return rows[0] ?? user;
    } catch (directError) {
      this.logger.warn('Direct Supabase profile lookup failed; using the service-role REST API.');
      const { data, error } = await this.dbService.getAccountRestClient()
        .from('users')
        .select('*')
        .eq('id', user.id)
        .maybeSingle();
      if (!error && data) {
        return {
          id: data.id,
          email: data.email ?? null,
          name: data.name ?? null,
          avatar: data.avatar ?? null,
          phone: data.phone ?? null,
          whatsappNumber: data.whatsapp_number ?? null,
          role: data.role ?? 'user',
          createdAt: data.created_at,
          updatedAt: data.updated_at,
          lastSignInAt: data.last_sign_in_at,
        };
      }

      // Neon is only the last read-only profile fallback; never trust its
      // potentially stale role after the authoritative Supabase read failed.
      const neonDb = this.dbService.getNeonDb();
      if (!neonDb) throw directError;
      this.logger.warn('Supabase REST profile lookup failed; trying the synchronized Neon replica.');
      const rows = await neonDb.select().from(schema.users).where(eq(schema.users.id, user.id)).limit(1);
      return rows[0] ? { ...rows[0], role: 'user' } : { ...user, role: 'user' };
    }
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    const updateData: Partial<typeof schema.users.$inferInsert> = { updatedAt: new Date() };
    if (dto.name !== undefined) updateData.name = dto.name;
    if (dto.avatar !== undefined) updateData.avatar = dto.avatar;

    // Supabase is the account write authority. Prefer direct PostgreSQL and
    // fall back to a synchronous service-role REST update if that connection
    // is degraded. A failed REST write is surfaced to the caller.
    try {
      const updated = await this.dbService.getAccountDb()
        .update(schema.users)
        .set(updateData)
        .where(eq(schema.users.id, userId))
        .returning();
      return updated[0] ?? null;
    } catch (directError) {
      this.logger.warn('Direct Supabase profile update failed; using the service-role REST API.');
      const payload: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (dto.name !== undefined) payload.name = dto.name;
      if (dto.avatar !== undefined) payload.avatar = dto.avatar;
      const { data, error } = await this.dbService.getAccountRestClient()
        .from('users')
        .update(payload)
        .eq('id', userId)
        .select('*')
        .maybeSingle();
      if (error) {
        this.logger.error(`Supabase REST profile update failed: ${error.message}`);
        throw directError;
      }
      return data ? {
        id: data.id,
        email: data.email ?? null,
        name: data.name ?? null,
        avatar: data.avatar ?? null,
        phone: data.phone ?? null,
        whatsappNumber: data.whatsapp_number ?? null,
        role: data.role ?? 'user',
        createdAt: data.created_at,
        updatedAt: data.updated_at,
        lastSignInAt: data.last_sign_in_at,
      } : null;
    }
  }
}
