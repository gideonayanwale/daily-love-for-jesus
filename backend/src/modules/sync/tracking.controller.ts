import { Body, Controller, Post, Req, UseGuards, UnauthorizedException } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SupabaseAuthGuard } from '../../common/guards/supabase-auth.guard';
import { SyncService } from './sync.service';

@ApiTags('Tracking')
@Controller('api/tracking')
@UseGuards(SupabaseAuthGuard)
@ApiBearerAuth()
export class TrackingController {
  constructor(private readonly syncService: SyncService) {}

  @Post('sync')
  @ApiOperation({ summary: "Sync an authenticated user's offline reading activity" })
  async sync(@Req() request: any, @Body() body: { logs?: unknown }) {
    const userId = request.user?.id;
    if (typeof userId !== 'string' || !userId) {
      throw new UnauthorizedException('A verified account is required to sync reading activity.');
    }
    return this.syncService.syncReadingLogs(userId, body?.logs, request.user);
  }
}
