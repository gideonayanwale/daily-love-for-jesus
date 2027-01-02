import { Module } from '@nestjs/common';
import { TasksService } from './tasks.service';
import { DevotionalsModule } from '../devotionals/devotionals.module';
import { SyncModule } from '../sync/sync.module';

@Module({
  imports: [DevotionalsModule, SyncModule],
  providers: [TasksService],
  exports: [TasksService],
})
export class TasksModule {}
