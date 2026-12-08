import { useQuery } from '@tanstack/react-query';
import { fetchAuthProviders } from '@/lib/api/google';
import { queryKeys } from '@/lib/query-keys';

/** Whether this server has Google sign-in switched on (ADR 0028); asked once, it does not change. */
export function useGoogleSignIn(): boolean {
  const { data } = useQuery({
    queryKey: queryKeys.authProviders,
    queryFn: ({ signal }) => fetchAuthProviders(signal),
    staleTime: Infinity,
  });
  return data?.google ?? false;
}
