import { Chess } from 'chess.js';
import { chessFrom, chessPgn, chessRules, chessSteps, chessView, CHESS_START } from './chess.js';
import type { GameRecord } from './games.js';

/** Plays the moves in turn from the start; fails the test when one is refused. */
function played(moves: string[]): GameRecord & { last: ReturnType<typeof chessRules.play> } {
  let record: GameRecord = { position: chessRules.start(), moves: [] };
  let last: ReturnType<typeof chessRules.play> = { ok: false, error: 'nothing played' };
  for (const move of moves) {
    last = chessRules.play(record, move, chessRules.turn(record.position));
    if (!last.ok) throw new Error(`${move}: ${last.error}`);
    record = { position: last.position, moves: [...record.moves, last.notation] };
  }
  return { ...record, last };
}

describe('chessRules', () => {
  it('starts from the usual position with white to move', () => {
    expect(chessRules.start()).toBe(CHESS_START);
    expect(chessRules.turn(CHESS_START)).toBe(0);
  });

  it('takes a move in SAN or by its squares and keeps it as SAN', () => {
    const start: GameRecord = { position: CHESS_START, moves: [] };
    const san = chessRules.play(start, 'Nf3', 0);
    const squares = chessRules.play(start, 'g1f3', 0);
    expect(san).toMatchObject({ ok: true, notation: 'Nf3', end: null });
    expect(squares).toEqual(san);
    expect(san.ok && chessRules.turn(san.position)).toBe(1);
  });

  it('refuses a move out of turn, an illegal one and nonsense, in words a player can read', () => {
    const start: GameRecord = { position: CHESS_START, moves: [] };
    expect(chessRules.play(start, 'e5', 1)).toEqual({ ok: false, error: 'It is not your move' });
    expect(chessRules.play(start, 'e5', 0)).toEqual({
      ok: false,
      error: 'e5 cannot be played here',
    });
    expect(chessRules.play(start, 'e2e5', 0).ok).toBe(false);
    expect(chessRules.play(start, 'hello', 0).ok).toBe(false);
    // chess.js reads "--" (with or without a check sign) as a turn passed; nobody passes.
    expect(chessRules.play(start, '--', 0)).toEqual({
      ok: false,
      error: '-- cannot be played here',
    });
    expect(chessRules.play(start, '--+', 0).ok).toBe(false);
    expect(chessRules.play({ position: CHESS_START, moves: ['e4'] }, '--', 1).ok).toBe(false);
    // A record that is not a game of chess is said to be that, not blamed on the move.
    expect(chessRules.play({ position: CHESS_START, moves: ['Qh5'] }, 'e4', 0)).toEqual({
      ok: false,
      error: 'The record of this game cannot be read',
    });
  });

  it('goes on with a game whose record already holds a pass, from before passes were refused', () => {
    const record: GameRecord = { position: CHESS_START, moves: ['e4', '--'] };
    expect(chessRules.play(record, 'd4', 0)).toMatchObject({ ok: true, notation: 'd4' });
    expect(chessSteps(['e4', '--', 'd4']).map((step) => step.san)).toEqual(['e4', '--', 'd4']);
  });

  it('plays a long game on move by move without replaying it every time', () => {
    // Audit 2026-12-18: each move replayed the whole record first, about 60 µs a ply, so the
    // work grew with the square of the game's length. Counted in moves chess.js makes, not in
    // time: one per ply here for the game itself and one for the referee, some 11,000 before.
    let seed = 20_261_218;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const chooser = new Chess();
    let record: GameRecord = { position: chessRules.start(), moves: [] };
    const moves = vi.spyOn(Chess.prototype, 'move');
    try {
      while (record.moves.length < 150) {
        const options = chooser.moves({ verbose: true });
        const quiet = options.filter((option) => option.piece !== 'p' && !option.captured);
        const pool = quiet.length > 0 && random() < 0.85 ? quiet : options;
        const choice = pool[Math.floor(random() * pool.length)] ?? options[0];
        if (!choice) break;
        chooser.move(choice);
        const result = chessRules.play(record, choice.san, chessRules.turn(record.position));
        if (!result.ok) throw new Error(`${choice.san}: ${result.error}`);
        record = { position: result.position, moves: [...record.moves, result.notation] };
        if (result.end) break;
      }
      expect(record.moves.length).toBeGreaterThan(100);
      expect(moves.mock.calls.length).toBeLessThanOrEqual(2 * record.moves.length + 1);
    } finally {
      moves.mockRestore();
    }
    expect(record.position).toBe(chessFrom(record.moves).fen());
    // The game itself takes a moment to generate; under a full `pnpm check` that passed five
    // seconds once.
  }, 20_000);

  it('keeps a game as it was when a move is refused', () => {
    const moves = ['e4', 'e5', 'Nf3'];
    const record: GameRecord = { position: chessFrom(moves).fen(), moves };
    expect(chessRules.play(record, 'e4', 1).ok).toBe(false);
    expect(chessRules.play(record, 'Nc6', 0).ok).toBe(false);
    expect(chessRules.play(record, '--', 1).ok).toBe(false);
    expect(chessRules.play(record, 'Nc6', 1)).toMatchObject({
      ok: true,
      position: chessFrom([...moves, 'Nc6']).fen(),
    });
  });

  it('ends the game on mate, for the side that gave it', () => {
    const scholar = played(['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#']);
    expect(scholar.last).toMatchObject({
      ok: true,
      notation: 'Qxf7#',
      end: { winner: 0, reason: 'checkmate' },
    });
    const fool = played(['f3', 'e5', 'g4', 'Qh4']);
    expect(fool.last).toMatchObject({ notation: 'Qh4#', end: { winner: 1, reason: 'checkmate' } });
  });

  it('calls the draws it knows: the same position a third time, stalemate, nothing left to mate with', () => {
    const shuffle = ['Nf3', 'Nf6', 'Ng1', 'Ng8'];
    expect(played([...shuffle, ...shuffle.slice(0, 3)]).last).toMatchObject({ end: null });
    expect(played([...shuffle, ...shuffle]).last).toMatchObject({
      end: { winner: null, reason: 'repetition' },
    });
    // The quickest stalemate known (Sam Loyd): black has no move and is not in check.
    const stalemate = played([
      'e3',
      'a5',
      'Qh5',
      'Ra6',
      'Qxa5',
      'h5',
      'h4',
      'Rah6',
      'Qxc7',
      'f6',
      'Qxd7+',
      'Kf7',
      'Qxb7',
      'Qd3',
      'Qxb8',
      'Qh7',
      'Qxc8',
      'Kg6',
      'Qe6',
    ]);
    expect(stalemate.last).toMatchObject({ end: { winner: null, reason: 'stalemate' } });
  });

  it('asks which piece when a pawn reaches the last rank, and takes the answer', () => {
    const promoting = played(['a4', 'b5', 'axb5', 'a6', 'bxa6', 'Bb7', 'axb7', 'Nc6']);
    expect(chessView(promoting.position).promotions).toEqual(new Set(['b7b8', 'b7a8']));
    expect(chessRules.play(promoting, 'b7a8', 0).ok).toBe(false);
    expect(chessRules.play(promoting, 'b7a8n', 0)).toMatchObject({ ok: true, notation: 'bxa8=N' });
    expect(chessRules.play(promoting, 'bxa8=Q', 0)).toMatchObject({ ok: true, notation: 'bxa8=Q' });
  });

  it('gives the game to the side with time left, unless it has nothing to mate with', () => {
    expect(chessRules.outOfTime(CHESS_START, 0)).toEqual({ winner: 1, reason: 'timeout' });
    expect(chessRules.outOfTime(CHESS_START, 1)).toEqual({ winner: 0, reason: 'timeout' });
    // White has a queen, black a bare king: white out of time is a draw, black out of time loses.
    const bareKing = '8/8/8/4k3/8/8/3Q4/4K3 w - - 0 1';
    expect(chessRules.outOfTime(bareKing, 0)).toEqual({ winner: null, reason: 'timeout' });
    expect(chessRules.outOfTime(bareKing, 1)).toEqual({ winner: 0, reason: 'timeout' });
    const loneKnight = '8/8/8/4k3/8/5n2/3Q4/4K3 w - - 0 1';
    expect(chessRules.outOfTime(loneKnight, 0)).toEqual({ winner: null, reason: 'timeout' });
  });
});

describe('what the board reads from a game', () => {
  it('knows where each piece may go, whether it is check, and every legal move in words', () => {
    const view = chessView(CHESS_START);
    expect(view.turn).toBe(0);
    expect(view.check).toBe(false);
    expect(view.targets.get('e2')).toEqual(['e3', 'e4']);
    expect(view.targets.get('g1')).toEqual(['f3', 'h3']);
    expect(view.targets.has('e1')).toBe(false);
    expect(view.legal).toHaveLength(20);
    expect(view.checked).toBeNull();
    expect(chessView(played(['e4', 'f5', 'Qh5']).position)).toMatchObject({
      check: true,
      checked: 'e8',
    });
  });

  it('plays a game back move by move, and stops where a record cannot be read', () => {
    const steps = chessSteps(['e4', 'd5', 'exd5', 'Qxd5']);
    expect(steps.map((step) => [step.from, step.to, step.captured])).toEqual([
      ['e2', 'e4', false],
      ['d7', 'd5', false],
      ['e4', 'd5', true],
      ['d8', 'd5', true],
    ]);
    expect(steps.at(-1)?.position).toBe(chessFrom(['e4', 'd5', 'exd5', 'Qxd5']).fen());
    expect(chessSteps(['e4', 'Ke7', 'Nf3'])).toHaveLength(1);
  });

  it('writes the game as PGN', () => {
    const pgn = chessPgn({
      white: 'Alice Adams',
      black: 'Bob "the rook" Brown',
      startedAt: '2026-12-11T10:00:00.000Z',
      moves: ['e4', 'e5', 'Bc4', 'Nc6', 'Qh5', 'Nf6', 'Qxf7#'].map((notation) => ({ notation })),
      result: { winner: 0, reason: 'checkmate' },
      site: 'https://example.org/games/1',
    });
    expect(pgn).toContain('[White "Alice Adams"]');
    expect(pgn).toContain(`[Black "Bob 'the rook' Brown"]`);
    expect(pgn).toContain('[Date "2026.12.11"]');
    expect(pgn).toContain('[Result "1-0"]');
    expect(pgn).toContain('1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0');
    // A game still going has no result yet, and every line of moves fits the format's 80.
    const long = chessPgn({
      white: 'a',
      black: 'b',
      startedAt: null,
      moves: Array.from({ length: 80 }, (_, index) => ({ notation: index % 2 ? 'Nf6' : 'Nf3' })),
      result: null,
      site: 'x',
    });
    expect(long).toContain('[Result "*"]');
    expect(long).toContain('[Date "????.??.??"]');
    expect(Math.max(...long.split('\n').map((line) => line.length))).toBeLessThanOrEqual(80);
  });
});
