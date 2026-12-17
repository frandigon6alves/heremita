import { MutationCache, QueryCache, QueryClient, type QueryKey } from '@tanstack/react-query';
import { loginRedirectFor } from '@/lib/routes';
import { hasCode, isNetworkError } from './failure';
import { isUnauthenticated } from './problem';
import { VIEWER_QUERY_KEY } from './viewer-key';

/** Longest `Retry-After` a query waits out on its own before showing the error. */
const MAX_RETRY_AFTER_MS = 5_000;

/**
 * Queries are retried at most once, and only when another try can succeed:
 * the network failed, or place search was busy (the API's token wait for the
 * geocoder ran out). Any other HTTP error or a body that breaks the contract
 * would fail the same way again. `failureCount` is 0 on the first failure.
 */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  return failureCount < 1 && (isNetworkError(error) || hasCode(error, 'geocoding_busy'));
}

/** Waits out a busy answer's `Retry-After` (≤ 5 s); TanStack's own backoff otherwise. */
export function queryRetryDelay(failureCount: number, error: unknown): number {
  if (hasCode(error, 'geocoding_busy') && error.retryAfterSeconds !== null) {
    return Math.min(error.retryAfterSeconds * 1000, MAX_RETRY_AFTER_MS);
  }
  return Math.min(1000 * 2 ** failureCount, 30_000);
}

/** The page the browser is on, as the 401 handler needs it. */
export interface CurrentLocation {
  pathname: string;
  search: string;
}

/**
 * Login URL for a client call that failed with 401 `unauthenticated` (the
 * session expired or was revoked); `null` when nothing should happen: the
 * viewer query reports "signed out" through 401 by design, and public pages
 * stay where they are.
 */
export function unauthenticatedRedirect(
  error: unknown,
  location: CurrentLocation,
  queryKey?: QueryKey,
): string | null {
  if (!isUnauthenticated(error) || queryKey?.[0] === VIEWER_QUERY_KEY[0]) {
    return null;
  }
  return loginRedirectFor(location.pathname, location.search);
}

/** How the browser client reads the current page and leaves it. */
export interface Navigation {
  location: () => CurrentLocation;
  redirect: (url: string) => void;
}

/** `navigation` is omitted on the server, where no client query runs. */
export function makeQueryClient(navigation?: Navigation): QueryClient {
  const handleError = (error: unknown, queryKey?: QueryKey) => {
    if (navigation === undefined) {
      return;
    }
    const target = unauthenticatedRedirect(error, navigation.location(), queryKey);
    if (target !== null) {
      navigation.redirect(target);
    }
  };

  return new QueryClient({
    queryCache: new QueryCache({ onError: (error, query) => handleError(error, query.queryKey) }),
    mutationCache: new MutationCache({ onError: (error) => handleError(error) }),
    defaultOptions: {
      // Above zero so that data rendered a moment ago is not refetched at once.
      queries: { staleTime: 30_000, retry: shouldRetryQuery, retryDelay: queryRetryDelay },
      // A retried mutation could apply twice.
      mutations: { retry: false },
    },
  });
}
