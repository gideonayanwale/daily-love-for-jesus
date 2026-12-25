import { Module } from '@nestjs/common';
import { SyncController } from './sync.controller';
import { SyncService } from './sync.service';
import { TrackingController } from './tracking.controller';
import { NotificationsController } from './notifications.controller';

@Module({
  controllers: [SyncController, TrackingController, NotificationsController],
  providers: [SyncService],
  exports: [SyncService],
})
export class SyncModule {}
