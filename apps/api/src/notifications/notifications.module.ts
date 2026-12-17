import { Module } from '@nestjs/common';
import { GamesModule } from '../games/games.module.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsListener } from './notifications.listener.js';
import { NotificationsService } from './notifications.service.js';

@Module({
  // For the listener: "your move" is not said to a player who has the board open.
  imports: [GamesModule],
  controllers: [NotificationsController],
  providers: [NotificationsService, NotificationsListener],
  exports: [NotificationsService],
})
export class NotificationsModule {}
