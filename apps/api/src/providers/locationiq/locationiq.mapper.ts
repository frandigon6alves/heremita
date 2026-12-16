import type { Locale, PlaceCategory, PlaceKey } from '@heremita/shared';
import { GEO_KEY_DECIMALS, roundCoordinate } from '../core/cache-keys.js';
import { categoryFromOsm } from '../core/categories.js';
import type { PlaceResult, ReverseQuery, SearchQuery } from '../core/contract.js';
import { haversineMeters } from '../core/geo.js';
import { PHOTON_INCLUDE } from '../photon/photon.mapper.js';
import {
  locationiqAnswerSchema,
  locationiqPlaceSchema,
  type LocationiqPlace,
} from './locationiq-schemas.js';

/** Autocomplete takes at most 20 results; Search and Nearby take 50. */
export const LOCATIONIQ_AUTOCOMPLETE_MAX = 20;
/** Lookup takes at most 3 OSM ids per request. */
export const LOCATIONIQ_LOOKUP_BATCH = 3;
/** Category browsing radius bounds, metres (Nearby accepts up to 500 km). */
const NEARBY_RADIUS = { min: 200, max: 50_000 } as const;
/** Bias zoom range; outside it the bias box stops changing. */
const BIAS_ZOOM = { min: 3, max: 18, fallback: 12 } as const;

const OSM_TYPE = { node: 'N', way: 'W', relation: 'R' } as const;

const AREA_PLACE_TYPES = new Set([
  'continent',
  'country',
  'state',
  'region',
  'province',
  'county',
  'municipality',
  'city',
  'town',
  'village',
  'hamlet',
  'city_district',
  'district',
  'borough',
  'suburb',
  'quarter',
  'neighbourhood',
  'island',
]);

/** Autocomplete speaks one language from a short list without Portuguese. */
const AUTOCOMPLETE_LANG: Readonly<Record<Locale, string>> = { en: 'en', es: 'es', 'pt-BR': 'en' };
/** Search, Reverse and Lookup take ISO 639-1 codes. */
const SEARCH_LANG: Readonly<Record<Locale, string>> = { en: 'en', es: 'es', 'pt-BR': 'pt' };

function baseUrl(locationiqUrl: string): string {
  return `${locationiqUrl.replace(/\/+$/, '')}/v1`;
}

function coordinate(value: number): string {
  return roundCoordinate(value, GEO_KEY_DECIMALS);
}

function cleanText(text: string): string {
  return text.normalize('NFKC').trim().replace(/\s+/g, ' ');
}

/** OSM `class:type` filters of the categories (`tag` on Autocomplete and Nearby). */
export function locationiqTags(categories: readonly PlaceCategory[]): string[] {
  return categories.flatMap((category) =>
    category === 'other'
      ? []
      : PHOTON_INCLUDE[category].map((include) => {
          const [, key, value] = include.split('.');
          return `${key}:${value ?? '*'}`;
        }),
  );
}

/** `west,south,east,north` around the bias centre, sized like the map at that zoom. */
function biasViewbox(center: { lng: number; lat: number }, zoom: number | undefined): string {
  const z = Math.min(
    BIAS_ZOOM.max,
    Math.max(BIAS_ZOOM.min, Math.round(zoom ?? BIAS_ZOOM.fallback)),
  );
  const half = 703 / 2 ** z;
  const west = Math.max(-180, center.lng - half);
  const east = Math.min(180, center.lng + half);
  const south = Math.max(-85, center.lat - half);
  const north = Math.min(85, center.lat + half);
  return [west, south, east, north].map(coordinate).join(',');
}

function areaParams(query: SearchQuery, params: URLSearchParams): void {
  if (query.within) {
    const { west, south, east, north } = query.within;
    params.set('viewbox', [west, south, east, north].map(coordinate).join(','));
    params.set('bounded', '1');
  } else if (query.bias) {
    params.set('viewbox', biasViewbox(query.bias.center, query.bias.zoom));
  }
}

/**
 * Canonical URL of a text search, without the key (it is the cache key; the key
 * is appended at request time). As-you-type and category searches go to
 * Autocomplete (it filters by `tag`), explicit searches to Search.
 */
export function locationiqSearchUrl(locationiqUrl: string, query: SearchQuery): string {
  const text = cleanText(query.text);
  const tags = locationiqTags(query.categories ?? []);
  if (query.intent === 'autocomplete' || tags.length > 0) {
    const params = new URLSearchParams({
      q: text,
      limit: String(Math.min(query.limit, LOCATIONIQ_AUTOCOMPLETE_MAX)),
      'accept-language': AUTOCOMPLETE_LANG[query.locale],
      dedupe: '1',
    });
    if (tags.length > 0) {
      params.set('tag', tags.join(','));
    }
    areaParams(query, params);
    return `${baseUrl(locationiqUrl)}/autocomplete?${params.toString()}`;
  }
  const params = new URLSearchParams({
    q: text,
    format: 'json',
    limit: String(query.limit),
    'accept-language': SEARCH_LANG[query.locale],
    addressdetails: '1',
    normalizecity: '1',
    dedupe: '1',
  });
  areaParams(query, params);
  return `${baseUrl(locationiqUrl)}/search?${params.toString()}`;
}

/** Radius that covers the bounding box, or the map at the bias zoom. */
function browseRadius(query: SearchQuery, center: { lng: number; lat: number }): number {
  const radius = query.within
    ? haversineMeters(center, { lng: query.within.east, lat: query.within.north })
    : 20_000_000 / 2 ** (query.bias?.zoom ?? BIAS_ZOOM.fallback);
  return Math.round(Math.min(NEARBY_RADIUS.max, Math.max(NEARBY_RADIUS.min, radius)));
}

/**
 * Canonical Nearby URL for category browsing without text ("museums near
 * here"), or `null` when the query has no area to browse.
 */
export function locationiqBrowseUrl(locationiqUrl: string, query: SearchQuery): string | null {
  const center = query.within
    ? {
        lng: (query.within.west + query.within.east) / 2,
        lat: (query.within.south + query.within.north) / 2,
      }
    : query.bias?.center;
  if (!center) {
    return null;
  }
  const params = new URLSearchParams({
    lat: coordinate(center.lat),
    lon: coordinate(center.lng),
    tag: locationiqTags(query.categories ?? []).join(',') || 'all',
    radius: String(browseRadius(query, center)),
    limit: String(query.limit),
    dedupe: '1',
  });
  return `${baseUrl(locationiqUrl)}/nearby?${params.toString()}`;
}

/**
 * Canonical "what's here" URL: Nearby around the point (Reverse answers one
 * address without its OSM class, so it cannot fill a `PlaceResult`).
 */
export function locationiqReverseUrl(locationiqUrl: string, query: ReverseQuery): string {
  const params = new URLSearchParams({
    lat: coordinate(query.point.lat),
    lon: coordinate(query.point.lng),
    tag: 'all',
    radius: String(query.radiusMeters),
    limit: String(query.limit),
    dedupe: '1',
  });
  return `${baseUrl(locationiqUrl)}/nearby?${params.toString()}`;
}

/** Canonical Lookup URLs, at most 3 sorted ids each, so the same set always gives the same URLs. */
export function locationiqLookupUrls(
  locationiqUrl: string,
  keys: readonly PlaceKey[],
  locale: Locale,
): string[] {
  const ids = [...new Set(keys)].map((key) => key.slice('osm:'.length).replace(':', '')).sort();
  const urls: string[] = [];
  for (let start = 0; start < ids.length; start += LOCATIONIQ_LOOKUP_BATCH) {
    const params = new URLSearchParams({
      osm_ids: ids.slice(start, start + LOCATIONIQ_LOOKUP_BATCH).join(','),
      format: 'json',
      'accept-language': SEARCH_LANG[locale],
      addressdetails: '1',
      normalizecity: '1',
    });
    urls.push(`${baseUrl(locationiqUrl)}/lookup?${params.toString()}`);
  }
  return urls;
}

/** The URL actually requested: the canonical one plus the key. */
export function withKey(canonicalUrl: string, key: string): string {
  return `${canonicalUrl}&key=${encodeURIComponent(key)}`;
}

function kindOf(place: LocationiqPlace): PlaceResult['kind'] {
  if (place.class === 'highway') {
    return 'street';
  }
  if (place.class === 'place' && place.type === 'house') {
    return 'address';
  }
  if (
    (place.class === 'place' && AREA_PLACE_TYPES.has(place.type)) ||
    (place.class === 'boundary' && place.type === 'administrative')
  ) {
    return 'area';
  }
  return 'poi';
}

export function placeFromLocationiq(place: LocationiqPlace): PlaceResult {
  const osmType = OSM_TYPE[place.osm_type];
  const address = place.address ?? {};
  const [first = place.display_name, ...rest] = place.display_name.split(', ');
  const name = place.display_place ?? place.name ?? address.name ?? first;
  const label = place.display_address ?? (first === name ? rest : [first, ...rest]).join(', ');
  return {
    key: `osm:${osmType}:${place.osm_id}`,
    ref: { osmType, osmId: place.osm_id },
    name,
    label,
    category: categoryFromOsm(place.class, place.type),
    kind: kindOf(place),
    osmKey: place.class,
    osmValue: place.type,
    location: { lng: place.lon, lat: place.lat },
    ...(place.boundingbox && {
      bbox: {
        south: place.boundingbox[0],
        north: place.boundingbox[1],
        west: place.boundingbox[2],
        east: place.boundingbox[3],
      },
    }),
    address: {
      houseNumber: address.house_number,
      street: address.road,
      district: address.suburb ?? address.neighbourhood ?? address.quarter,
      city: address.city ?? address.town ?? address.village ?? address.municipality,
      state: address.state,
      postcode: address.postcode,
      country: address.country,
      countryCode: address.country_code?.toUpperCase(),
    },
  };
}

export interface ParsedLocationiqAnswer {
  places: PlaceResult[];
  /** Items that failed the schema (postcodes, non-OSM datasets) and were left out. */
  dropped: number;
}

/** `undefined` when the answer is neither a list nor a place (an error object). */
export function parseLocationiqAnswer(body: unknown): ParsedLocationiqAnswer | undefined {
  const answer = locationiqAnswerSchema.safeParse(body);
  if (!answer.success) {
    return undefined;
  }
  const seen = new Set<string>();
  const places: PlaceResult[] = [];
  let dropped = 0;
  for (const raw of answer.data) {
    const parsed = locationiqPlaceSchema.safeParse(raw);
    if (!parsed.success) {
      dropped += 1;
      continue;
    }
    const place = placeFromLocationiq(parsed.data);
    if (!seen.has(place.key)) {
      seen.add(place.key);
      places.push(place);
    }
  }
  return { places, dropped };
}
