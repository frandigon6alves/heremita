import { describe, expect, it } from 'vitest';
import {
  FakeOutbound,
  MemoryCache,
  upstreamFixture,
  WarningRecorder,
} from '../../../test/places/provider-doubles.js';
import { CACHE_TTL_MS } from '../core/cache-keys.js';
import { ProviderError, type ReverseQuery, type SearchQuery } from '../core/contract.js';
import { LocationiqGeocoder } from './locationiq.geocoder.js';

const LOCATIONIQ = 'https://locationiq.example.org';
const KEY = 'pk.test-secret';

const SEARCH: SearchQuery = { text: 'empire state', locale: 'en', intent: 'submit', limit: 6 };
const REVERSE: ReverseQuery = {
  point: { lng: -73.9857, lat: 40.7484 },
  locale: 'en',
  radiusMeters: 150,
  limit: 5,
};

function build(outbound: FakeOutbound) {
  const cache = new MemoryCache();
  const logger = new WarningRecorder();
  const geocoder = new LocationiqGeocoder({
    locationiqUrl: LOCATIONIQ,
    apiKey: KEY,
    outbound,
    cache,
    logger,
  });
  return { geocoder, cache, logger };
}

function ok(name: string) {
  return { status: 200, body: upstreamFixture(name) };
}

describe('LocationiqGeocoder', () => {
  it('sends_the_key_but_caches_under_the_url_without_it_for_a_day', async () => {
    const outbound = new FakeOutbound(ok('doc_locationiq_search'));
    const { geocoder, cache } = build(outbound);

    const places = await geocoder.search(SEARCH);

    expect(places.map((place) => place.key)).toEqual(['osm:W:34633854']);
    const [request] = outbound.requests;
    expect(request?.host).toBe('locationiq');
    expect(request?.url).toContain(`&key=${KEY}`);
    const [cacheKey, entry] = [...cache.entries][0] ?? [];
    expect(cacheKey).toBe(`geo:v1:locationiq:${request?.url.replace(`&key=${KEY}`, '')}`);
    expect(cacheKey).not.toContain(KEY);
    expect(entry?.ttlMs).toBe(CACHE_TTL_MS.locationiqSearch);
  });

  it('answers_nothing_found_with_an_empty_list_cached_for_an_hour', async () => {
    const { geocoder, cache } = build(
      new FakeOutbound({ status: 404, body: upstreamFixture('doc_locationiq_error_404') }),
    );

    await expect(geocoder.search(SEARCH)).resolves.toEqual([]);

    expect([...cache.entries.values()].map((entry) => entry.ttlMs)).toEqual([
      CACHE_TTL_MS.locationiqSearchEmpty,
    ]);
  });

  it('marks_only_as_you_type_text_searches_as_autocomplete', async () => {
    const outbound = new FakeOutbound(ok('doc_locationiq_autocomplete'));
    const { geocoder } = build(outbound);

    await geocoder.search({ ...SEARCH, intent: 'autocomplete' });
    await geocoder.search(SEARCH);
    await geocoder.reverse(REVERSE);

    expect(outbound.requests.map((request) => request.autocomplete)).toEqual([true, false, false]);
  });

  it('answers_what_is_here_from_nearby_for_a_day', async () => {
    const outbound = new FakeOutbound(ok('doc_locationiq_nearby'));
    const { geocoder, cache } = build(outbound);

    const places = await geocoder.reverse(REVERSE);

    expect(places.map((place) => place.name)).toEqual(['Empire State Building', 'NY Skyride']);
    expect(new URL(outbound.requests[0]?.url ?? '').pathname).toBe('/v1/nearby');
    expect([...cache.entries.values()].map((entry) => entry.ttlMs)).toEqual([
      CACHE_TTL_MS.locationiqReverse,
    ]);
  });

  it('browses_categories_without_text_only_inside_an_area', async () => {
    const outbound = new FakeOutbound(ok('doc_locationiq_nearby'));
    const { geocoder } = build(outbound);

    await expect(geocoder.search({ ...SEARCH, text: '', categories: ['sight'] })).resolves.toEqual(
      [],
    );
    expect(outbound.requests).toHaveLength(0);

    await geocoder.search({
      ...SEARCH,
      text: '',
      categories: ['sight'],
      bias: { center: { lng: -73.9857, lat: 40.7484 }, zoom: 15 },
    });
    expect(new URL(outbound.requests[0]?.url ?? '').pathname).toBe('/v1/nearby');
  });

  it('looks_keys_up_in_batches_of_three_cached_under_47_hours', async () => {
    const outbound = new FakeOutbound(ok('doc_locationiq_lookup'));
    const { geocoder, cache } = build(outbound);

    const places = await geocoder.lookup(
      ['osm:W:50637691', 'osm:N:1', 'osm:N:2', 'osm:N:3'],
      'pt-BR',
    );

    expect(outbound.requests).toHaveLength(2);
    expect(places.map((place) => place.key)).toEqual(['osm:W:50637691', 'osm:W:50637691']);
    expect([...cache.entries.values()].map((entry) => entry.ttlMs)).toEqual([
      CACHE_TTL_MS.locationiqLookup,
      CACHE_TTL_MS.locationiqLookup,
    ]);
    expect(CACHE_TTL_MS.locationiqLookup).toBeLessThanOrEqual(48 * 60 * 60 * 1000);
  });

  it('looks_nothing_up_for_no_keys', async () => {
    const outbound = new FakeOutbound(ok('doc_locationiq_lookup'));
    const { geocoder } = build(outbound);

    await expect(geocoder.lookup([], 'en')).resolves.toEqual([]);
    expect(outbound.requests).toHaveLength(0);
  });

  it('turns_a_401_into_unavailable_and_warns_without_the_key', async () => {
    const { geocoder, cache, logger } = build(
      new FakeOutbound({ status: 401, body: { error: 'Invalid key' } }),
    );

    const error = await geocoder.search(SEARCH).catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('unavailable');
    expect(logger.warnings.join('\n')).toMatch(/LOCATIONIQ_KEY/);
    expect(logger.warnings.join('\n')).not.toContain(KEY);
    expect((error as Error).message).not.toContain(KEY);
    expect(cache.entries.size).toBe(0);
  });

  it('turns_a_400_into_bad_request_and_a_non_list_into_bad_response', async () => {
    const bad = build(new FakeOutbound({ status: 400, body: { error: 'Invalid Request' } }));
    const odd = build(new FakeOutbound({ status: 200, body: { error: 'oops' } }));

    await expect(bad.geocoder.search(SEARCH)).rejects.toMatchObject({ kind: 'bad_request' });
    await expect(odd.geocoder.search(SEARCH)).rejects.toMatchObject({ kind: 'bad_response' });
  });
});
