import { Injectable } from '@nestjs/common';

/**
 * Who has which game open right now (ADR 0032), kept by the gateway as sockets say they watch a
 * game and stop: in memory, like presence, so one API process (the realtime side is single
 * instance). Two questions are asked of it: how many members who are not playing are looking
 * (the count on the game's page, never their names), and whether a player has the board in
 * front of them, in which case "your move" needs no notification.
 */
@Injectable()
export class GameRoomsService {
  /** Game → member → how many of their sockets have it open. */
  private readonly open = new Map<string, Map<string, number>>();

  /** True when the member had no socket on the game before. */
  join(gameId: string, userId: string): boolean {
    const members = this.open.get(gameId) ?? new Map<string, number>();
    this.open.set(gameId, members);
    const sockets = members.get(userId) ?? 0;
    members.set(userId, sockets + 1);
    return sockets === 0;
  }

  /** True when that was the member's last socket on the game. */
  leave(gameId: string, userId: string): boolean {
    const members = this.open.get(gameId);
    const sockets = members?.get(userId);
    if (!members || sockets === undefined) return false;
    if (sockets > 1) {
      members.set(userId, sockets - 1);
      return false;
    }
    members.delete(userId);
    if (members.size === 0) this.open.delete(gameId);
    return true;
  }

  isOpenFor(gameId: string, userId: string): boolean {
    return this.open.get(gameId)?.has(userId) ?? false;
  }

  /** Members with the game open who are not among `playerIds`. */
  watchers(gameId: string, playerIds: readonly string[]): number {
    const members = this.open.get(gameId);
    if (!members) return 0;
    return [...members.keys()].filter((userId) => !playerIds.includes(userId)).length;
  }
}
