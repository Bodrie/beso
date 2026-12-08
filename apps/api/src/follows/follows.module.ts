import { Module } from '@nestjs/common';
import { UsersModule } from '../users/users.module.js';
import { FollowsController } from './follows.controller.js';
import { FollowsService } from './follows.service.js';
import { MyFollowsController } from './my-follows.controller.js';

@Module({
  imports: [UsersModule],
  controllers: [MyFollowsController, FollowsController],
  providers: [FollowsService],
  exports: [FollowsService],
})
export class FollowsModule {}
