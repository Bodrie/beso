import {
  GAME_NAMES,
  type GameEnd,
  type GamePlayer,
  type GameSummary,
  type Seat,
  otherSeat,
} from '@beso/shared/games';
import { firstName } from '@/lib/names';

/** What the seats are called in chess: the first to move is white. */
export const SEAT_NAMES = ['White', 'Black'] as const;

export const playerAt = (game: Pick<GameSummary, 'players'>, seat: Seat): GamePlayer =>
  game.players[seat];

/** The other player, for someone who plays; null for someone watching. */
export function opponentOf(game: Pick<GameSummary, 'players' | 'mySeat'>): GamePlayer | null {
  return game.mySeat === null ? null : playerAt(game, otherSeat(game.mySeat));
}

/** "Alice Adams vs Bob Brown", white first. */
export const gameTitle = (game: Pick<GameSummary, 'players'>): string =>
  `${game.players[0].user.name} vs ${game.players[1].user.name}`;

/** "Chess", for a heading. */
export const gameName = (game: Pick<GameSummary, 'type'>): string => {
  const name = GAME_NAMES[game.type];
  return name.charAt(0).toUpperCase() + name.slice(1);
};

const DRAWS: Partial<Record<GameEnd['reason'], string>> = {
  stalemate: 'Draw by stalemate',
  agreement: 'Draw by agreement',
  repetition: 'Draw: the same position came up three times',
  material: 'Draw: nothing is left to mate with',
  'fifty-moves': 'Draw by the fifty-move rule',
  timeout: 'Draw: time ran out, but nothing was left to mate with',
};

/** How the game ended, said to whoever reads it: a player hears "you", a watcher the names. */
export function resultSentence(game: Pick<GameSummary, 'players' | 'mySeat' | 'result'>): string {
  const { result, mySeat } = game;
  if (!result) return '';
  if (result.winner === null) return DRAWS[result.reason] ?? 'Draw';
  const winner = firstName(playerAt(game, result.winner).user.name);
  const loser = firstName(playerAt(game, otherSeat(result.winner)).user.name);
  const iWon = mySeat === result.winner;
  const iLost = mySeat !== null && !iWon;
  if (result.reason === 'resignation') {
    if (iWon) return `You won: ${loser} resigned`;
    return iLost ? `You resigned: ${winner} won` : `${winner} won: ${loser} resigned`;
  }
  if (result.reason === 'timeout') {
    if (iWon) return `You won on time`;
    return iLost ? `You ran out of time: ${winner} won` : `${winner} won on time`;
  }
  if (iWon) return 'You won by checkmate';
  return `${winner} won by checkmate`;
}

/** One line on where a game stands, for the lists and the top of its page. */
export function statusLine(
  game: Pick<GameSummary, 'status' | 'players' | 'mySeat' | 'turn' | 'result' | 'createdById'>,
): string {
  const opponent = opponentOf(game);
  if (game.status === 'invited') {
    if (!opponent) return 'An invitation';
    const invitedByMe = playerAt(game, game.mySeat ?? 0).user.id === game.createdById;
    return invitedByMe
      ? `Waiting for ${firstName(opponent.user.name)} to answer`
      : `${firstName(opponent.user.name)} invited you`;
  }
  if (game.status === 'declined') return 'The invitation was declined';
  if (game.status === 'cancelled') return 'Called off: this game does not count';
  if (game.status === 'finished') return resultSentence(game);
  if (game.turn === null) return '';
  if (game.mySeat === null) return `${firstName(playerAt(game, game.turn).user.name)} to move`;
  return game.turn === game.mySeat
    ? 'Your move'
    : `${firstName(playerAt(game, game.turn).user.name)} to move`;
}

/** A clock's face: `4:05`, `1:02:03` past the hour, never below zero. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** Whom each choice of who may watch lets in, in words. */
export const VISIBILITY_LABELS = {
  followers: 'People who follow either of you',
  public: 'Everyone',
  players: 'Only the two of you',
} as const;
