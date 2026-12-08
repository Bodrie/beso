import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Paginated, UserPublic } from '@beso/shared';
import type { Story, StoryGroup } from '@beso/shared/stories';
import { ZodResponse } from 'nestjs-zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CursorQueryDto, IdParamDto, UserIdParamDto } from '../common/params.dto.js';
import { UserListDto } from '../common/responses.dto.js';
import { CreateStoryDto, StoryDto, StoryFeedDto, StoryGroupDto } from './stories.dto.js';
import { StoriesService } from './stories.service.js';

@ApiTags('stories')
@Controller()
export class StoriesController {
  constructor(private readonly stories: StoriesService) {}

  @Post('stories')
  // As for posts; what really bounds a member is `STORY_MAX_ACTIVE`.
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ZodResponse({ status: 201, type: StoryDto })
  create(@CurrentUser() user: AuthUser, @Body() body: CreateStoryDto): Promise<Story> {
    return this.stories.create(user.id, body);
  }

  /** The row above the feed: the caller's stories and those of the people they follow. */
  @Get('stories/feed')
  @ZodResponse({ status: 200, type: StoryFeedDto })
  feed(@CurrentUser() user: AuthUser): Promise<Paginated<StoryGroup>> {
    return this.stories.feed(user.id);
  }

  /** Who opened one of the caller's stories, newest first. */
  @Get('stories/:id/viewers')
  @ZodResponse({ status: 200, type: UserListDto })
  viewers(
    @CurrentUser() user: AuthUser,
    @Param() params: IdParamDto,
    @Query() query: CursorQueryDto,
  ): Promise<Paginated<UserPublic>> {
    return this.stories.viewers(user.id, params.id, query);
  }

  /** The caller opened the story; a second call changes nothing. */
  @Post('stories/:id/view')
  @HttpCode(204)
  view(@CurrentUser() user: AuthUser, @Param() params: IdParamDto): Promise<void> {
    return this.stories.view(user.id, params.id);
  }

  @Delete('stories/:id')
  @HttpCode(204)
  remove(@CurrentUser() user: AuthUser, @Param() params: IdParamDto): Promise<void> {
    return this.stories.delete(user.id, params.id);
  }

  /** That member's stories on show, as the caller may see them. */
  @Get('users/:userId/stories')
  @ZodResponse({ status: 200, type: StoryGroupDto })
  byUser(@CurrentUser() user: AuthUser, @Param() params: UserIdParamDto): Promise<StoryGroup> {
    return this.stories.byUser(user.id, params.userId);
  }
}
