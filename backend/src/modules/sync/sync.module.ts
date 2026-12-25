import { Module } from '@nestjs/common';
import { SyncController } from './sync.controller';
import { SyncService } from './sync.service';
import { TrackingController } from './tracking.controller';

@Module({
  controllers: [SyncController, TrackingController],
  providers: [SyncService],
  exports: [SyncService],
})
export class SyncModule {}
