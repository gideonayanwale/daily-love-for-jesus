import { Controller, Get, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
// @ts-ignore - the ESM package is synchronously loadable on the project's Node 24 runtime.
import { createRealtime } from '@neon/realtime/server';
// @ts-ignore - the ESM package is synchronously loadable on the project's Node 24 runtime.
import { drizzleAdapter } from '@neon/realtime-drizzle';
import { eq, sql } from 'drizzle-orm';
import * as schema from '@db/schema';
import { DatabaseService } from '../../database/database.service';
import { SupabaseAuthGuard } from '../../common/guards/supabase-auth.guard';

let realtimeServer: any = null;

@ApiTags('Realtime')
@Controller('api/realtime')
@UseGuards(SupabaseAuthGuard)
@ApiBearerAuth()
export class RealtimeController {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly configService: ConfigService,
  ) {}

  @Get('change-clock')
  @ApiOperation({
    summary: 'Issue an authenticated, short-lived Neon Realtime capability for database refresh events',
  })
  async getChangeClock() {
    const secret = this.configService.get<string>('integrations.neonRealtimeSecret')?.trim();
    const url = this.configService.get<string>('integrations.neonRealtimeUrl')?.trim();
    const db = this.databaseService.getNeonDb();
    if (!secret || !url || !db) {
      throw new ServiceUnavailableException('Database realtime is not configured.');
    }

    if (!realtimeServer) {
      realtimeServer = createRealtime({
        secret,
        db: process.env.NEON_DATABASE_NAME || 'neondb',
        adapter: drizzleAdapter(),
      });
    }

    const query = db
      .select({
        id: schema.realtimeChangeClock.id,
        version: sql<string>`${schema.realtimeChangeClock.version}::text`.as('version'),
      })
      .from(schema.realtimeChangeClock)
      .where(eq(schema.realtimeChangeClock.id, 'all'));

    const sealedQuery = await realtimeServer.query(query).seal();
    return { query: sealedQuery, url };
  }
}
