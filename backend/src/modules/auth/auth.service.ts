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
    } catch (error) {
      // The auth guard has already verified the Supabase JWT. Neon is only a
      // profile replica fallback; it is never used to authenticate a request.
      const neonDb = this.dbService.getNeonDb();
      if (!neonDb) throw error;
      this.logger.warn('Supabase profile lookup failed; trying the synchronized Neon profile replica.');
      const rows = await neonDb.select().from(schema.users).where(eq(schema.users.id, user.id)).limit(1);
      return rows[0] ? { ...rows[0], role: 'user' } : { ...user, role: 'user' };
    }
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    const updateData: Partial<typeof schema.users.$inferInsert> = { updatedAt: new Date() };
    if (dto.name !== undefined) updateData.name = dto.name;
    if (dto.avatar !== undefined) updateData.avatar = dto.avatar;

    // Supabase is the account write authority. A failed write is surfaced;
    // no asynchronous best-effort dual write can create split-brain profiles.
    const updated = await this.dbService.getAccountDb()
      .update(schema.users)
      .set(updateData)
      .where(eq(schema.users.id, userId))
      .returning();

    const profile = updated[0];
    if (!profile) return null;

    // Profile edits are explicit writes, unlike request-time auth snapshots.
    // Mirror only the edited fields so subsequent authenticated requests cannot
    // overwrite them with stale values captured before this mutation.
    const neonDb = this.dbService.getNeonDb();
    if (neonDb) {
      await neonDb.update(schema.users).set(updateData).where(eq(schema.users.id, userId));
    }

    return profile;
  }
}
