import { Controller, Delete, Get, HttpCode, Param, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { KnownFollowers, Paginated, UserPublic } from '@beso/shared';
import { ZodResponse } from 'nestjs-zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { UserIdParamDto } from '../common/params.dto.js';
import { KnownFollowersDto, UserListDto } from '../common/responses.dto.js';
import { FollowsQueryDto } from './follows.dto.js';
import { FollowsService } from './follows.service.js';

@ApiTags('follows')
@Controller('users/:userId')
export class FollowsController {
  constructor(private readonly follows: FollowsService) {}

  @Put('follow')
  @HttpCode(204)
  follow(@CurrentUser() user: AuthUser, @Param() params: UserIdParamDto): Promise<void> {
    return this.follows.follow(user.id, params.userId);
  }

  @Delete('follow')
  @HttpCode(204)
  unfollow(@CurrentUser() user: AuthUser, @Param() params: UserIdParamDto): Promise<void> {
    return this.follows.unfollow(user.id, params.userId);
  }

  /** Takes that member off the caller's followers (R20); nobody is told. */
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
