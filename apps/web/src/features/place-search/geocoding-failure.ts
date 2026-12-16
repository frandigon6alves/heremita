import { hasCode, isNetworkError, problemCodeOf, requestIdOf } from '@/lib/api/failure';

/** Why a search or reverse lookup failed, as the inline message explains it. */
export type GeocodingFailure =
  | { kind: 'busy' }
  /** The day's search quota is used up; `resumesAt` from `Retry-After` (00:00 UTC), when sent. */
  | { kind: 'quota'; resumesAt: Date | null }
  | { kind: 'unavailable' }
  | { kind: 'offline' }
  | { kind: 'unexpected'; code: string | undefined; requestId: string | undefined };

/** Classifies an error thrown by an E42/E43 query. */
export function geocodingFailure(error: unknown, now = Date.now()): GeocodingFailure {
  if (isNetworkError(error)) {
    return { kind: 'offline' };
  }
  if (hasCode(error, 'geocoding_quota_exhausted')) {
    const seconds = error.retryAfterSeconds;
    return { kind: 'quota', resumesAt: seconds === null ? null : new Date(now + seconds * 1000) };
  }
  if (hasCode(error, 'geocoding_busy')) {
    return { kind: 'busy' };
  }
  if (hasCode(error, 'geocoding_unavailable')) {
    return { kind: 'unavailable' };
  }
  return {
    kind: 'unexpected',
    code: problemCodeOf(error) ?? undefined,
    requestId: requestIdOf(error) ?? undefined,
  };
}
