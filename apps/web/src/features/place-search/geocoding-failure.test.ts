import { describe, expect, it } from 'vitest';
import { ApiProblemError } from '@/lib/api/problem';
import { geocodingFailure } from './geocoding-failure';

function quotaProblem(retryAfterSeconds: number | null): ApiProblemError {
  return new ApiProblemError(
    {
      type: 'urn:heremita:problem:geocoding_quota_exhausted',
      title: 'Place search used up for today',
      status: 503,
      detail: 'quota',
      instance: '/api/v1/places/search',
      code: 'geocoding_quota_exhausted',
    },
    null,
    retryAfterSeconds,
  );
}

describe('geocodingFailure', () => {
  it('dates_the_end_of_a_used_up_quota_from_retry_after', () => {
    const now = Date.parse('2026-12-16T22:30:00Z');

    expect(geocodingFailure(quotaProblem(5400), now)).toEqual({
      kind: 'quota',
      resumesAt: new Date('2026-12-17T00:00:00Z'),
    });
  });

  it('leaves_the_end_unknown_without_retry_after', () => {
    expect(geocodingFailure(quotaProblem(null))).toEqual({ kind: 'quota', resumesAt: null });
  });
});
