import { Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { SyncService } from './sync.service';
import { SupabaseAuthGuard } from '../../common/guards/supabase-auth.guard';
import { Roles, RolesGuard } from '../../common/guards/roles.guard';
import { Public } from '../../common/decorators/public.decorator';

@ApiTags('Sync')
@Controller('api/sync')
export class SyncController {
  constructor(private readonly syncService: SyncService) {}

  @Public()
  @Get('health')
  @ApiOperation({ summary: 'Report independent database availability and service readiness' })
  async getHealth() {
    const status = await this.syncService.checkHealth();
    const contentAvailable = status.neon.connected || status.supabase.connected;
    return {
      status: contentAvailable ? 'available' : 'unavailable',
      capabilities: {
        contentRead: contentAvailable,
        accountDatabase: status.supabase.connected,
        identityProvider: 'supabase-auth',
        profileReplica: status.neon.connected,
      },
      databases: {
        neon: status.neon.connected ? 'connected' : 'unavailable',
        supabase: status.supabase.connected ? 'connected' : 'unavailable',
      },
      timestamp: new Date().toISOString(),
    };
  }

  @Post('run')
  @UseGuards(SupabaseAuthGuard, RolesGuard)
  @Roles('admin')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Run the allow-listed user and published-devotional replication jobs' })
  async runSync() {
    const started = Date.now();
    const results = await this.syncService.runSync();
    const errors = results.flatMap((result) => result.errors);
    return {
      ok: errors.length === 0,
      durationMs: Date.now() - started,
      tables: results,
      errors: errors.length ? errors : undefined,
    };
  }
}
