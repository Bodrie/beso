import { Chess, DEFAULT_POSITION, type Move } from 'chess.js';
import type { GameEnd, GameMove, GameRecord, GameRules, PlayResult, Seat } from './games.js';

/**
 * The rules of chess for the games engine (ADR 0032), over chess.js: a position is a FEN, a
 * move is kept as SAN, and the referee replays the record before judging a move, because a
 * draw by repetition is a fact about the game and not about the position. An entry of its own
 * (`@beso/shared/chess`): the API referees with it, the web loads it with the board.
 */
export const CHESS_START: string = DEFAULT_POSITION;

/** A move by its squares, as a board hands it over: "e2e4", "e7e8q". */
const SQUARES_MOVE = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/;

/**
 * What chess.js writes for a null move: the side to move passing its turn, which analysis
 * needs and a game never allows. It reads "--" so (and "--+", "--!?", …) as any other move.
 */
const NULL_MOVE = '--';

/** The game replayed from the start. Throws when the record is not a game of chess. */
export function chessFrom(moves: readonly string[]): Chess {
  const chess = new Chess();
  for (const san of moves) chess.move(san);
  return chess;
}

const seatOf = (color: 'w' | 'b'): Seat => (color === 'w' ? 0 : 1);

export function chessTurn(position: string): Seat {
  return position.split(' ')[1] === 'b' ? 1 : 0;
}

/** How the game stands for the referee once a move was made by `mover`. */
function endOf(chess: Chess, mover: Seat): GameEnd | null {
  if (chess.isCheckmate()) return { winner: mover, reason: 'checkmate' };
  if (chess.isStalemate()) return { winner: null, reason: 'stalemate' };
  if (chess.isInsufficientMaterial()) return { winner: null, reason: 'material' };
  if (chess.isThreefoldRepetition()) return { winner: null, reason: 'repetition' };
  if (chess.isDrawByFiftyMoves()) return { winner: null, reason: 'fifty-moves' };
  return null;
}

/**
 * Games played lately, each as it stands after its record, keyed by that record (audit
 * 2026-12-18): judging a move replayed the whole game first, about 60 µs a ply, so every move of
 * a long game cost more than the one before. A game played on finds itself here and makes the
 * one move; a record that is not here (another process, a move the caller did not keep) is
 * replayed as ever. At most `KEPT_PLIES_MAX` plies are kept, the least recent go first.
 */
const kept = new Map<string, { chess: Chess; plies: number }>();
const KEPT_PLIES_MAX = 20_000;
let keptPlies = 0;
const recordKey = (moves: readonly string[]): string => moves.join(' ');

/** The game after `moves`, taken out of `kept` (it is about to change) or replayed. */
function gameAfter(moves: readonly string[]): Chess {
  const key = recordKey(moves);
  const found = kept.get(key);
  if (!found) return chessFrom(moves);
  kept.delete(key);
  keptPlies -= found.plies;
  return found.chess;
}

function keep(moves: readonly string[], chess: Chess): void {
  kept.set(recordKey(moves), { chess, plies: moves.length });
  keptPlies += moves.length;
  for (const [key, game] of kept) {
    if (keptPlies <= KEPT_PLIES_MAX) break;
    kept.delete(key);
    keptPlies -= game.plies;
  }
}

function playChess(record: GameRecord, move: string, seat: Seat): PlayResult {
  let chess: Chess;
  try {
    chess = gameAfter(record.moves);
  } catch {
    return { ok: false, error: 'The record of this game cannot be read' };
  }
  if (seatOf(chess.turn()) !== seat) {
    keep(record.moves, chess);
    return { ok: false, error: 'It is not your move' };
  }
  const squares = SQUARES_MOVE.exec(move.toLowerCase());
  const refused: PlayResult = { ok: false, error: `${move} cannot be played here` };
  let made: Move;
  try {
    // chess.js changes nothing when it refuses a move.
    made = squares
      ? chess.move({ from: squares[1] ?? '', to: squares[2] ?? '', promotion: squares[3] })
      : chess.move(move);
  } catch {
    keep(record.moves, chess);
    return refused;
  }
  // Nobody passes in chess (audit 2026-12-18). A record that already holds a pass is still
  // replayed as chess.js reads it, so such a game goes on instead of becoming unreadable.
  if (made.san === NULL_MOVE) {
    chess.undo();
    keep(record.moves, chess);
    return refused;
  }
  const result: PlayResult = {
    ok: true,
    position: chess.fen(),
    notation: made.san,
    end: endOf(chess, seat),
  };
  keep([...record.moves, made.san], chess);
  return result;
}

/**
 * A player whose time ran out loses, unless the other side has nothing left to mate with: a
 * king alone, or a king with one bishop or one knight, never wins, so that is a draw.
 */
function outOfTime(position: string, seat: Seat): GameEnd {
  const opponent: Seat = seat === 0 ? 1 : 0;
  const theirColour = opponent === 0 ? 'w' : 'b';
  const theirPieces = new Chess(position, { skipValidation: true })
    .board()
    .flat()
    .flatMap((piece) =>
      piece && piece.color === theirColour && piece.type !== 'k' ? [piece.type] : [],
    );
  const cannotMate =
    theirPieces.length === 0 ||
    (theirPieces.length === 1 && (theirPieces[0] === 'b' || theirPieces[0] === 'n'));
  return { winner: cannotMate ? null : opponent, reason: 'timeout' };
}

export const chessRules: GameRules = {
  start: () => CHESS_START,
  turn: chessTurn,
  play: playChess,
  outOfTime,
};

/** What a board needs to know about a position, read once. */
export type ChessView = {
  position: string;
  turn: Seat;
  check: boolean;
  /** The square of the king that is in check, for the board to mark. */
  checked: string | null;
  /** Where each piece that may move can go: the squares a board lights up. */
  targets: Map<string, string[]>;
  /** The moves that are a pawn reaching the last rank, as "e7e8": those ask which piece. */
  promotions: Set<string>;
  /** Every legal move in SAN, for a move that is typed. */
  legal: string[];
};

export function chessView(position: string): ChessView {
  const chess = new Chess(position, { skipValidation: true });
  const targets = new Map<string, string[]>();
  const promotions = new Set<string>();
  const legal: string[] = [];
  for (const move of chess.moves({ verbose: true })) {
    legal.push(move.san);
    targets.set(move.from, [...new Set([...(targets.get(move.from) ?? []), move.to])]);
    if (move.isPromotion()) promotions.add(`${move.from}${move.to}`);
  }
  const check = chess.isCheck();
  return {
    position,
    turn: seatOf(chess.turn()),
    check,
    checked: check ? (chess.findPiece({ type: 'k', color: chess.turn() })[0] ?? null) : null,
    targets,
    promotions,
    legal,
  };
}

/** One step of a game played back: the position it led to, and the squares it joined. */
export type ChessStep = {
  position: string;
  from: string;
  to: string;
  san: string;
  check: boolean;
  captured: boolean;
  /** The piece a pawn became, as its letter: q, r, b or n. */
  promotion: string | null;
};

/**
 * The game move by move, for the board's "last move" and for playing a finished game back.
 * A record that cannot be read gives what could be read of it.
 */
export function chessSteps(moves: readonly string[]): ChessStep[] {
  const chess = new Chess();
  const steps: ChessStep[] = [];
  for (const san of moves) {
    let made: Move;
    try {
      made = chess.move(san);
    } catch {
      break;
    }
    steps.push({
      position: made.after,
      from: made.from,
      to: made.to,
      san: made.san,
      check: chess.isCheck(),
      captured: made.isCapture(),
      promotion: made.promotion ?? null,
    });
  }
  return steps;
}

/** A line of the PGN's header; a quote in a name would end the value early. */
const tag = (name: string, value: string): string => `[${name} "${value.replaceAll('"', "'")}"]`;

const RESULT_TAG = (end: GameEnd | null): string => {
  if (!end) return '*';
  if (end.winner === null) return '1/2-1/2';
  return end.winner === 0 ? '1-0' : '0-1';
};

/** The game as PGN, the file every chess program reads. */
export function chessPgn(game: {
  white: string;
  black: string;
  startedAt: string | null;
  moves: readonly Pick<GameMove, 'notation'>[];
  result: GameEnd | null;
  site: string;
}): string {
  const date = game.startedAt ? game.startedAt.slice(0, 10).replaceAll('-', '.') : '????.??.??';
  const result = RESULT_TAG(game.result);
  const words: string[] = [];
  for (const [index, move] of game.moves.entries()) {
    if (index % 2 === 0) words.push(`${index / 2 + 1}.`);
    words.push(move.notation);
  }
  words.push(result);
  // Lines of at most 80 characters, as the format asks of what it calls movetext.
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (line.length + word.length + 1 > 80) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return [
    tag('Event', 'BeSo game'),
    tag('Site', game.site),
    tag('Date', date),
    tag('Round', '-'),
    tag('White', game.white),
    tag('Black', game.black),
    tag('Result', result),
    '',
    ...lines,
    '',
  ].join('\n');
}
