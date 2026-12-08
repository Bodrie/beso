import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { CommentsModule } from '../comments/comments.module.js';
import { PostsModule } from '../posts/posts.module.js';
import { StoriesModule } from '../stories/stories.module.js';
import { AdminController } from './admin.controller.js';
import { AdminService } from './admin.service.js';

@Module({
  imports: [AuthModule, PostsModule, CommentsModule, StoriesModule],
  controllers: [AdminController],
  providers: [AdminService],
})
export class AdminModule {}
