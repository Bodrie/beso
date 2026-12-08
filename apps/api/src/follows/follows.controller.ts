import { Controller, Delete, Get, HttpCode, Param, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { FollowState, KnownFollowers, Paginated, UserPublic } from '@beso/shared';
import { ZodResponse } from 'nestjs-zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { UserIdParamDto } from '../common/params.dto.js';
import { FollowStateDto, KnownFollowersDto, UserListDto } from '../common/responses.dto.js';
import { FollowsQueryDto } from './follows.dto.js';
import { FollowsService } from './follows.service.js';

@ApiTags('follows')
@Controller('users/:userId')
export class FollowsController {
  constructor(private readonly follows: FollowsService) {}

  /** Follows that member, or asks to when their account is private (ADR 0025); says which. */
  @Put('follow')
  @ZodResponse({ status: 200, type: FollowStateDto })
  follow(@CurrentUser() user: AuthUser, @Param() params: UserIdParamDto): Promise<FollowState> {
    return this.follows.follow(user.id, params.userId);
  }

  /** Unfollows, or takes back a request that is still waiting. */
  @Delete('follow')
  @HttpCode(204)
  unfollow(@CurrentUser() user: AuthUser, @Param() params: UserIdParamDto): Promise<void> {
    return this.follows.unfollow(user.id, params.userId);
  }

  /** Lets that member follow the caller: the answer to their request (ADR 0025). */
  @Put('follower')
  @HttpCode(204)
  acceptFollower(@CurrentUser() user: AuthUser, @Param() params: UserIdParamDto): Promise<void> {
    return this.follows.accept(user.id, params.userId);
  }

  /**
   * Takes that member off the caller's followers (R20), or says no to their request; nobody
   * is told.
   */
  @Delete('follower')
  @HttpCode(204)
  removeFollower(@CurrentUser() user: AuthUser, @Param() params: UserIdParamDto): Promise<void> {
    return this.follows.removeFollower(user.id, params.userId);
  }

  /** Which of that member's followers the caller follows: a count and the newest few. */
  @Get('followers/known')
  @ZodResponse({ status: 200, type: KnownFollowersDto })
  knownFollowers(
    @CurrentUser() user: AuthUser,
    @Param() params: UserIdParamDto,
  ): Promise<KnownFollowers> {
    return this.follows.knownFollowers(user.id, params.userId);
  }

  @Get('followers')
  @ZodResponse({ status: 200, type: UserListDto })
  followers(
    @CurrentUser() user: AuthUser,
    @Param() params: UserIdParamDto,
    @Query() query: FollowsQueryDto,
  ): Promise<Paginated<UserPublic>> {
    return this.follows.followers(user.id, params.userId, query);
  }

  @Get('following')
  @ZodResponse({ status: 200, type: UserListDto })
  following(
    @CurrentUser() user: AuthUser,
    @Param() params: UserIdParamDto,
    @Query() query: FollowsQueryDto,
  ): Promise<Paginated<UserPublic>> {
    return this.follows.following(user.id, params.userId, query);
  }
}
