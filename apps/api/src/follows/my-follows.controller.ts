import { Controller, Delete, Get, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { MeResponse, Paginated, UnreadCount, UserPublic } from '@beso/shared';
import { ZodResponse } from 'nestjs-zod';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { MeResponseDto, UnreadCountDto, UserListDto } from '../common/responses.dto.js';
import { UsersService } from '../users/users.service.js';
import { FollowsQueryDto } from './follows.dto.js';
import { FollowsService } from './follows.service.js';

/** The caller's own side of a private account (ADR 0025): the switch, and who is asking. */
@ApiTags('follows')
@Controller('users/me')
export class MyFollowsController {
  constructor(
    private readonly follows: FollowsService,
    private readonly users: UsersService,
  ) {}

  /** Who asked to follow the caller and waits for the answer, newest first. */
  @Get('follow-requests')
  @ZodResponse({ status: 200, type: UserListDto })
  requests(
    @CurrentUser() user: AuthUser,
    @Query() query: FollowsQueryDto,
  ): Promise<Paginated<UserPublic>> {
    return this.follows.requests(user.id, query);
  }

  @Get('follow-requests/count')
  @ZodResponse({ status: 200, type: UnreadCountDto })
  requestCount(@CurrentUser() user: AuthUser): Promise<UnreadCount> {
    return this.follows.requestCount(user.id);
  }

  /** From now on new followers are asked about; the ones there are stay. */
  @Put('private')
  @ZodResponse({ status: 200, type: MeResponseDto })
  async makePrivate(@CurrentUser() user: AuthUser): Promise<MeResponse> {
    await this.follows.setPrivate(user.id, true);
    return { user: await this.users.getPrivateById(user.id) };
  }

  /** Open to everyone again; whoever was waiting follows now. */
  @Delete('private')
  @ZodResponse({ status: 200, type: MeResponseDto })
  async makePublic(@CurrentUser() user: AuthUser): Promise<MeResponse> {
    await this.follows.setPrivate(user.id, false);
    return { user: await this.users.getPrivateById(user.id) };
  }
}
