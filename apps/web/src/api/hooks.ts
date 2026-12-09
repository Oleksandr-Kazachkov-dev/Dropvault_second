import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiRequestError, apiFetch } from './client';
import type { Game, OfferPage, SessionUser } from './types';

const ME_KEY = ['me'] as const;

/** The signed-in user, or null when nobody is signed in. Never throws for "not signed in". */
export function useMe() {
  return useQuery({
    queryKey: ME_KEY,
    queryFn: async (): Promise<SessionUser | null> => {
      try {
        return await apiFetch<SessionUser>('/auth/me', { redirectOn401: false });
      } catch (error) {
        if (error instanceof ApiRequestError && error.status === 401) return null;
        throw error;
      }
    },
    staleTime: 60_000,
    retry: false,
  });
}

export function useLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (credentials: { username: string; password: string }) => apiFetch<SessionUser>('/auth/login', { method: 'POST', body: credentials, redirectOn401: false }),
    onSuccess: (user) => {
      client.setQueryData(ME_KEY, user);
    },
  });
}

export function useLogout() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<{ loggedOut: true }>('/auth/logout', { method: 'POST', redirectOn401: false }),
    // Only a confirmed sign-out forgets the user. `me` is updated in place so the pages watching it redirect; every other
    // cached answer belonged to that user and is dropped. (client.clear() would detach the watchers from `me`.)
    onSuccess: () => {
      client.setQueryData(ME_KEY, null);
      client.removeQueries({ predicate: (query) => query.queryKey[0] !== ME_KEY[0] });
    },
  });
}

export function useGames() {
  return useQuery({ queryKey: ['games'], queryFn: () => apiFetch<Game[]>('/games'), staleTime: 5 * 60_000 });
}

/** How often the catalog re-reads stock and state on its own. */
const CATALOG_POLL_MS = 15_000;

/** One page of offers for a query string. The API is the authority; this only fetches and measures the clock skew. */
export function useOffers(search: string) {
  return useQuery({
    queryKey: ['offers', search],
    queryFn: async (): Promise<OfferPage> => {
      const page = await apiFetch<Omit<OfferPage, 'skewMs'>>(`/offers${search ? `?${search}` : ''}`);
      return { ...page, skewMs: Date.parse(page.serverNow) - Date.now() };
    },
    placeholderData: keepPreviousData,
    refetchInterval: CATALOG_POLL_MS,
  });
}
