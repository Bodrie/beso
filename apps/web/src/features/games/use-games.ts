import {
  type QueryClient,
  infiniteQueryOptions,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  GAME_SOCKET_EVENTS,
  type Game,
  type GameRef,
  type GameWatchers,
  gameRefSchema,
  gameWatchAckSchema,
  gameWatchersSchema,
} from '@beso/shared/games';
import { useEffect } from 'react';
import { toast } from 'sonner';
import { useChat } from '@/features/chat/chat-context';
import { isApiClientError } from '@/lib/api/client';
import {
  fetchFinishedGames,
  fetchGame,
  fetchOpenGames,
  fetchWatchableGames,
} from '@/lib/api/games';
import { NO_CURSOR } from '@/lib/infinite';
import { queryKeys } from '@/lib/query-keys';

export const openGamesQueryOptions = queryOptions({
  queryKey: queryKeys.games.open,
  queryFn: ({ signal }) => fetchOpenGames(signal),
});

/** The viewer's invitations and the games they are playing. */
export function useOpenGames() {
  return useQuery(openGamesQueryOptions);
}

/** Games being played that the viewer may watch. */
export function useWatchableGames() {
  return useQuery({
    queryKey: queryKeys.games.watch,
    queryFn: ({ signal }) => fetchWatchableGames(signal),
  });
}

export function useFinishedGames() {
  return useInfiniteQuery(
    infiniteQueryOptions({
      queryKey: queryKeys.games.finished,
      queryFn: ({ pageParam, signal }) => fetchFinishedGames({ cursor: pageParam, signal }),
      initialPageParam: NO_CURSOR,
      getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    }),
  );
}

export const gameQueryOptions = (gameId: string) =>
  queryOptions({
    queryKey: queryKeys.games.detail(gameId),
    queryFn: ({ signal }) => fetchGame(gameId, signal),
    // A game that is not there (gone with an account, or never the viewer's to see) stays so.
    retry: false,
  });

export function useGame(gameId: string) {
  return useQuery(gameQueryOptions(gameId));
}

/** A game as the server just answered it: its page shows it, and the lists are read again. */
export function receiveGame(queryClient: QueryClient, game: Game): void {
  queryClient.setQueryData(queryKeys.games.detail(game.id), game);
  void queryClient.invalidateQueries({ queryKey: queryKeys.games.lists });
}

/**
 * Something done to a game (an answer, a resignation, a draw, a rematch): every route answers
 * the game as it is afterwards. A refusal is said as the server worded it, and the game is read
 * again, since a 409 means it is not what this tab thought.
 */
export function useGameAction<Input>(
  action: (input: Input) => Promise<Game>,
  { failed, onDone }: { failed: string; onDone?: (game: Game) => void },
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: action,
    onSuccess: (game) => {
      receiveGame(queryClient, game);
      onDone?.(game);
    },
    onError: (error) => {
      toast.error(isApiClientError(error) ? error.message : failed);
      void queryClient.invalidateQueries({ queryKey: queryKeys.games.all });
    },
  });
}

/**
 * Games live (ADR 0032). The server says which game changed and nothing else; whoever shows it
 * reads it again, as that viewer may see it. With `gameId`, the socket also joins that game's
 * room, which is how a member who is not playing hears of the moves, and how the players learn
 * that somebody watches. Joined again after every reconnect; pushes missed in a gap are made up
 * for by reading everything once the socket is back.
 */
export function useGamesLive(gameId?: string): void {
  const queryClient = useQueryClient();
  const { connected, getSocket } = useChat();

  useEffect(() => {
    const socket = connected ? getSocket() : null;
    if (!socket) return undefined;
    const onUpdate = (payload: GameRef) => {
      const parsed = gameRefSchema.safeParse(payload);
      if (!parsed.success) return;
      void queryClient.invalidateQueries({ queryKey: queryKeys.games.detail(parsed.data.gameId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.games.lists });
    };
    const setWatchers = (id: string, watchers: number) =>
      queryClient.setQueryData<Game>(
        queryKeys.games.detail(id),
        (game) => game && { ...game, watchers },
      );
    const onWatchers = (payload: GameWatchers) => {
      const parsed = gameWatchersSchema.safeParse(payload);
      if (parsed.success) setWatchers(parsed.data.gameId, parsed.data.count);
    };
    socket.on(GAME_SOCKET_EVENTS.update, onUpdate);
    socket.on(GAME_SOCKET_EVENTS.watchers, onWatchers);
    // Whatever was pushed while this was not listening.
    void queryClient.invalidateQueries({ queryKey: queryKeys.games.all });
    if (gameId) {
      socket.emit(GAME_SOCKET_EVENTS.watch, { gameId }, (answer) => {
        const ack = gameWatchAckSchema.safeParse(answer);
        if (ack.success && ack.data.ok) setWatchers(gameId, ack.data.watchers);
      });
    }
    return () => {
      socket.off(GAME_SOCKET_EVENTS.update, onUpdate);
      socket.off(GAME_SOCKET_EVENTS.watchers, onWatchers);
      if (gameId) socket.emit(GAME_SOCKET_EVENTS.unwatch, { gameId });
    };
  }, [connected, getSocket, gameId, queryClient]);
}
