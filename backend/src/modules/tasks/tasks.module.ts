import { Module } from '@nestjs/common';
import { TasksService } from './tasks.service';
import { DevotionalsModule } from '../devotionals/devotionals.module';
import { SyncModule } from '../sync/sync.module';
import { CommunityModule } from '../community/community.module';

@Module({
  imports: [DevotionalsModule, SyncModule, CommunityModule],
  providers: [TasksService],
  exports: [TasksService],
})
export class TasksModule {}
