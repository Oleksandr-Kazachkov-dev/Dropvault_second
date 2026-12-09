/** A failed API call: the HTTP status, the stable error code and a message that is safe to show. */
export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

/** Messages for the codes a player can meet. Anything else shows the server's own message. */
const MESSAGES: Record<string, string> = {
  INVALID_CREDENTIALS: 'Wrong username or password.',
  UNAUTHENTICATED: 'Please sign in to continue.',
  FORBIDDEN: 'You do not have access to this page.',
  GIFT_ALREADY_CLAIMED: 'This link was already used.',
  GIFT_EXPIRED: 'This link has expired.',
  GIFT_NOT_FOUND: 'Gift not found.',
  NETWORK: 'Cannot reach the server. Check your connection and try again.',
  INTERNAL_ERROR: 'Something went wrong on our side. Please try again.',
};

let onUnauthorized: (() => void) | undefined;

/** The app registers what to do when a call comes back 401 (send the player to the login page). */
export function setUnauthorizedHandler(handler: (() => void) | undefined): void {
  onUnauthorized = handler;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Calls that expect a 401 (login, "who am I") turn this off. */
  redirectOn401?: boolean;
}

interface Envelope {
  data?: unknown;
  error?: { code?: string; message?: string };
}

async function readEnvelope(response: Response): Promise<Envelope> {
  try {
    return (await response.json()) as Envelope;
  } catch {
    return {};
  }
}

/** Calls the api through the web origin (`/api/...`) with the session cookie, and unwraps `{ data }`. */
export async function apiFetch<T>(path: string, { method = 'GET', body, redirectOn401 = true }: RequestOptions = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: 'include',
      headers: method === 'GET' ? undefined : { 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
  } catch {
    throw new ApiRequestError(0, 'NETWORK', MESSAGES.NETWORK ?? 'Network error');
  }
  const envelope = await readEnvelope(response);
  if (!response.ok) {
    const code = envelope.error?.code ?? 'UNKNOWN';
    if (response.status === 401 && redirectOn401) onUnauthorized?.();
    throw new ApiRequestError(response.status, code, MESSAGES[code] ?? envelope.error?.message ?? 'The request failed.');
  }
  return envelope.data as T;
}

/** The message to show for any thrown value. */
export function messageOf(error: unknown): string {
  return error instanceof ApiRequestError ? error.message : 'Something went wrong. Please try again.';
}
