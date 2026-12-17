import { Logger } from '@nestjs/common';
import type { Locale, PlaceKey } from '@heremita/shared';
import { z } from 'zod';
import { CACHE_TTL_MS, cacheKeys } from '../core/cache-keys.js';
import {
  ProviderError,
  providerPlaceSchema,
  type GeocodingProvider,
  type PlaceLookup,
  type PlaceResult,
  type ReverseQuery,
  type SearchQuery,
} from '../core/contract.js';
import type { OutboundClient } from '../core/outbound.js';
import type { AdapterDeps } from '../core/providers.module.js';
import type { ProviderCacheService } from '../core/provider-cache.service.js';
import {
  locationiqBrowseUrl,
  locationiqLookupUrls,
  locationiqReverseUrl,
  locationiqSearchUrl,
  parseLocationiqAnswer,
  withKey,
} from './locationiq.mapper.js';

const placesSchema = z.array(providerPlaceSchema);

export interface LocationiqGeocoderOptions {
  locationiqUrl: string;
  /** Access token; sent as `key`, never part of a cache key or a log line. */
  apiKey: string;
  outbound: Pick<OutboundClient, 'get'>;
  cache: Pick<ProviderCacheService, 'remember'>;
  logger?: Pick<Logger, 'warn'>;
}

/**
 * Search, "what's here" and lookup on LocationIQ (OSM data, so place keys stay
 * `osm:<type>:<id>`). Free plan terms: answers may be stored, request-response
 * pairs cached for at most 48 h (`CACHE_TTL_MS.locationiq*`), and the site shows
 * a "Search by LocationIQ.com" link.
 */
export class LocationiqGeocoder implements GeocodingProvider, PlaceLookup {
  readonly id = 'locationiq';
  private readonly logger: Pick<Logger, 'warn'>;

  constructor(private readonly options: LocationiqGeocoderOptions) {
    this.logger = options.logger ?? new Logger(LocationiqGeocoder.name);
  }

  search(query: SearchQuery, signal?: AbortSignal): Promise<PlaceResult[]> {
    const text = query.text.trim();
    const url =
      text === ''
        ? locationiqBrowseUrl(this.options.locationiqUrl, query)
        : locationiqSearchUrl(this.options.locationiqUrl, query);
    if (url === null) {
      return Promise.resolve([]);
    }
    return this.options.cache.remember(
      cacheKeys.geo(this.id, url),
      placesSchema,
      () => this.fetchPlaces(url, query.intent === 'autocomplete' && text !== '', signal),
      (places) =>
        places.length === 0 ? CACHE_TTL_MS.locationiqSearchEmpty : CACHE_TTL_MS.locationiqSearch,
      signal,
    );
  }

  reverse(query: ReverseQuery, signal?: AbortSignal): Promise<PlaceResult[]> {
    const url = locationiqReverseUrl(this.options.locationiqUrl, query);
    return this.options.cache.remember(
      cacheKeys.geo(this.id, url),
      placesSchema,
      () => this.fetchPlaces(url, false, signal),
      () => CACHE_TTL_MS.locationiqReverse,
      signal,
    );
  }

  async lookup(
    keys: readonly PlaceKey[],
    locale: Locale,
    signal?: AbortSignal,
  ): Promise<PlaceResult[]> {
    const batches = await Promise.all(
      locationiqLookupUrls(this.options.locationiqUrl, keys, locale).map((url) =>
        this.options.cache.remember(
          cacheKeys.geo(this.id, url),
          placesSchema,
          () => this.fetchPlaces(url, false, signal),
          () => CACHE_TTL_MS.locationiqLookup,
          signal,
        ),
      ),
    );
    return batches.flat();
  }

  private async fetchPlaces(
    url: string,
    autocomplete: boolean,
    signal: AbortSignal | undefined,
  ): Promise<PlaceResult[]> {
    const response = await this.options.outbound.get({
      host: 'locationiq',
      url: withKey(url, this.options.apiKey),
      autocomplete,
      signal,
    });
    // "Unable to geocode": nothing there.
    if (response.status === 404) {
      return [];
    }
    if (response.status === 401) {
      this.logger.warn('LocationIQ answered 401: LOCATIONIQ_KEY is invalid or inactive');
      throw new ProviderError(this.id, 'unavailable', 'LocationIQ refused the access token');
    }
    if (response.status !== 200) {
      throw new ProviderError(this.id, 'bad_request', `LocationIQ answered ${response.status}`);
    }
    const answer = parseLocationiqAnswer(response.body);
    if (!answer) {
      throw new ProviderError(this.id, 'bad_response', 'LocationIQ answer is not a place list');
    }
    if (answer.dropped > 0) {
      this.logger.warn(`LocationIQ answer had ${answer.dropped} invalid item(s); dropped`);
    }
    return answer.places;
  }
}

/** Adapter factory for `ProvidersModule.forRoot({ locationiq })`. */
export function locationiqAdapter({ env, outbound, cache }: AdapterDeps): LocationiqGeocoder {
  if (!env.LOCATIONIQ_URL || !env.LOCATIONIQ_KEY) {
    throw new Error(
      'LOCATIONIQ_URL and LOCATIONIQ_KEY are required when GEOCODING_PROVIDER=locationiq',
    );
  }
  return new LocationiqGeocoder({
    locationiqUrl: env.LOCATIONIQ_URL,
    apiKey: env.LOCATIONIQ_KEY,
    outbound,
    cache,
  });
}
