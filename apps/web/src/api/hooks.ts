import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { ApiRequestError, apiFetch } from './client';
import type { DropState } from '../ui';
import type { AdminDrop, AdminPayment, CreateDropInput, Game, OfferDetail, OfferPage, Payment, PaymentStatus, Purchase, Receipt, Reservation, ReserveInput, SessionUser, UnitWindow } from './types';

const ME_KEY = ['me'] as const;

/**
 * Drop every cached answer except `me`: they belonged to whoever was signed in. Called when that person signs out,
 * when a 401 shows the session ended, and when someone signs in, so the next user never sees the previous one's
 * purchases or receipts. (client.clear() would detach the watchers from `me`.)
 */
export function forgetUserData(client: QueryClient): void {
  client.removeQueries({ predicate: (query) => query.queryKey[0] !== ME_KEY[0] });
}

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
      forgetUserData(client);
      client.setQueryData(ME_KEY, user);
    },
  });
}

export function useLogout() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<{ loggedOut: true }>('/auth/logout', { method: 'POST', redirectOn401: false }),
    // Only a confirmed sign-out forgets the user. `me` is updated in place so the pages watching it redirect.
    onSuccess: () => {
      client.setQueryData(ME_KEY, null);
      forgetUserData(client);
    },
  });
}

export function useGames() {
  return useQuery({ queryKey: ['games'], queryFn: () => apiFetch<Game[]>('/games'), staleTime: 5 * 60_000 });
}

/** How often the catalog re-reads stock and state on its own. */
const CATALOG_POLL_MS = 15_000;
/** The offer page watches one drop closely: stock, serials and holds change under the player's hands. */
const OFFER_POLL_MS = 5_000;
/** The checkout return page asks for the payment's status this often until it is final. */
const PAYMENT_POLL_MS = 1_500;

/** The back office re-reads stock this often while any listed drop is live or sold out (a sold-out drop still changes as holds expire). */
const ADMIN_LIVE_POLL_MS = 2_000;
/** With nothing live but something upcoming, look now and then so an opening shows up without a reload. */
const ADMIN_IDLE_POLL_MS = 15_000;
const ADMIN_PAYMENTS_POLL_MS = 5_000;

/** The skew of a server timestamp against this browser's clock, taken when the response arrives. */
const skewOf = (serverNow: string): number => Date.parse(serverNow) - Date.now();

/** One page of offers for a query string. The API is the authority; this only fetches and measures the clock skew. */
export function useOffers(search: string) {
  return useQuery({
    queryKey: ['offers', search],
    queryFn: async (): Promise<OfferPage> => {
      const page = await apiFetch<Omit<OfferPage, 'skewMs'>>(`/offers${search ? `?${search}` : ''}`);
      return { ...page, skewMs: skewOf(page.serverNow) };
    },
    placeholderData: keepPreviousData,
    refetchInterval: CATALOG_POLL_MS,
  });
}

export function useOffer(id: string) {
  return useQuery({
    queryKey: ['offer', id],
    queryFn: async (): Promise<OfferDetail> => {
      const offer = await apiFetch<Omit<OfferDetail, 'skewMs'>>(`/offers/${id}`);
      return { ...offer, skewMs: skewOf(offer.serverNow) };
    },
    refetchInterval: OFFER_POLL_MS,
    retry: false,
  });
}

/** One window of a numbered offer's serials, with who holds what. Only asked for numbered offers. */
export function useUnits(offerId: string, from: number, to: number, enabled: boolean) {
  return useQuery({
    queryKey: ['units', offerId, from, to],
    queryFn: () => apiFetch<UnitWindow>(`/offers/${offerId}/units?from=${from}&to=${to}`),
    enabled,
    // The previous window stays on screen while the next one loads, so the grid keeps its keyboard focus.
    placeholderData: keepPreviousData,
    refetchInterval: OFFER_POLL_MS,
  });
}

const withSkew = (reservation: Omit<Reservation, 'skewMs'>): Reservation => ({ ...reservation, skewMs: skewOf(reservation.serverNow) });

/** The player's live holds on one offer. */
export function useMyReservations(offerId: string) {
  return useQuery({
    queryKey: ['reservations', offerId],
    queryFn: async (): Promise<Reservation[]> => (await apiFetch<Array<Omit<Reservation, 'skewMs'>>>(`/me/reservations?offerId=${offerId}`)).map(withSkew),
    refetchInterval: OFFER_POLL_MS,
  });
}

/** One hold by id, kept fresh while it is active so expiry and payment show up without a reload. */
export function useReservation(id: string | undefined) {
  return useQuery({
    queryKey: ['reservation', id],
    queryFn: async (): Promise<Reservation> => withSkew(await apiFetch<Omit<Reservation, 'skewMs'>>(`/reservations/${id}`)),
    enabled: id !== undefined,
    refetchInterval: (query) => (query.state.data?.status === 'active' ? OFFER_POLL_MS : false),
  });
}

/** Reserves units. Whatever the outcome, stock, serials and holds are re-read: the server decides what is true. */
export function useReserve(offerId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: ReserveInput): Promise<Reservation> => withSkew(await apiFetch<Omit<Reservation, 'skewMs'>>(`/offers/${offerId}/reservations`, { method: 'POST', body: input })),
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['offer', offerId] }),
        client.invalidateQueries({ queryKey: ['units', offerId] }),
        client.invalidateQueries({ queryKey: ['reservations', offerId] }),
        client.invalidateQueries({ queryKey: ['offers'] }),
      ]);
    },
  });
}

/** Starts the payment for a hold; the answer says where to send the player. Nothing here confirms a purchase. */
export function useCheckout() {
  return useMutation({
    mutationFn: (reservationId: string) => apiFetch<{ paymentId: string; payUrl: string }>(`/reservations/${reservationId}/checkout`, { method: 'POST' }),
  });
}

const FINAL_PAYMENT_STATUSES: ReadonlySet<string> = new Set(['succeeded', 'failed', 'refund_required']);

/** The payment's status from the server, polled until it is final. This is the only source of "confirmed". */
export function usePayment(id: string | undefined) {
  return useQuery({
    queryKey: ['payment', id],
    queryFn: () => apiFetch<Payment>(`/payments/${id}`),
    enabled: id !== undefined,
    retry: false,
    refetchInterval: (query) => (query.state.status === 'error' || (query.state.data && FINAL_PAYMENT_STATUSES.has(query.state.data.status)) ? false : PAYMENT_POLL_MS),
  });
}

export function usePurchases() {
  return useQuery({ queryKey: ['purchases'], queryFn: () => apiFetch<Purchase[]>('/me/purchases') });
}

export function useReceipt(id: string | null) {
  return useQuery({ queryKey: ['receipt', id], queryFn: () => apiFetch<Receipt>(`/receipts/${id}`), enabled: id !== null, staleTime: Infinity });
}

/** Opens a gift link. The first call marks it used; the answer is the purchase it delivers. */
export function useClaimGift() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (token: string) => apiFetch<{ claimedAt: string; purchase: Purchase }>('/gifts/claim', { method: 'POST', body: { token } }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['purchases'] }),
  });
}

/**
 * Every drop with its stock counters, newest opening first, optionally only one state. One request carries all the
 * counters, so live stock costs one call every 2 s however many drops are live, and it stops when nothing needs watching.
 */
export function useAdminDrops(state: DropState | '') {
  return useQuery({
    queryKey: ['admin', 'drops', state],
    queryFn: () => apiFetch<AdminDrop[]>(`/admin/drops${state ? `?state=${state}` : ''}`),
    refetchInterval: (query) => {
      const drops = query.state.data;
      if (!drops) return false;
      if (drops.some((drop) => drop.state === 'live' || drop.state === 'sold_out')) return ADMIN_LIVE_POLL_MS;
      return drops.some((drop) => drop.state === 'upcoming') ? ADMIN_IDLE_POLL_MS : false;
    },
  });
}

export function useCreateDrop() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateDropInput) => apiFetch<AdminDrop>('/admin/drops', { method: 'POST', body: input }),
    onSuccess: () => Promise.all([client.invalidateQueries({ queryKey: ['admin'] }), client.invalidateQueries({ queryKey: ['offers'] })]),
  });
}

/** The newest payments with their whole webhook history, optionally one status. */
export function useAdminPayments(status: PaymentStatus | '') {
  return useQuery({
    queryKey: ['admin', 'payments', status],
    queryFn: () => apiFetch<AdminPayment[]>(`/admin/payments${status ? `?status=${status}` : ''}`),
    refetchInterval: ADMIN_PAYMENTS_POLL_MS,
  });
}
