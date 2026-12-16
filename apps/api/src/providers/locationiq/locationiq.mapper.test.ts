import { describe, expect, it } from 'vitest';
import { upstreamFixture } from '../../../test/places/provider-doubles.js';
import type { SearchQuery } from '../core/contract.js';
import {
  locationiqBrowseUrl,
  locationiqLookupUrls,
  locationiqReverseUrl,
  locationiqSearchUrl,
  locationiqTags,
  parseLocationiqAnswer,
  withKey,
} from './locationiq.mapper.js';

const BASE = 'https://locationiq.example.org/';
const SUBMIT: SearchQuery = {
  text: '  Torre   de Belém ',
  locale: 'pt-BR',
  intent: 'submit',
  limit: 6,
};

function paramsOf(url: string): Record<string, string> {
  return Object.fromEntries(new URL(url).searchParams);
}

describe('locationiqSearchUrl', () => {
  it('sends_explicit_searches_to_search_in_portuguese_without_the_key', () => {
    const url = locationiqSearchUrl(BASE, SUBMIT);

    expect(url.startsWith('https://locationiq.example.org/v1/search?')).toBe(true);
    expect(paramsOf(url)).toEqual({
      q: 'Torre de Belém',
      format: 'json',
      limit: '6',
      'accept-language': 'pt',
      addressdetails: '1',
      normalizecity: '1',
      dedupe: '1',
    });
    expect(url).not.toContain('key=');
  });

  it('sends_as_you_type_searches_to_autocomplete_in_a_language_it_speaks', () => {
    const url = locationiqSearchUrl(BASE, { ...SUBMIT, intent: 'autocomplete', limit: 50 });

    expect(new URL(url).pathname).toBe('/v1/autocomplete');
    expect(paramsOf(url)).toMatchObject({ limit: '20', 'accept-language': 'en' });
    expect(
      paramsOf(locationiqSearchUrl(BASE, { ...SUBMIT, intent: 'autocomplete', locale: 'es' })),
    ).toMatchObject({ 'accept-language': 'es' });
  });

  it('biases_to_a_box_around_the_centre_and_bounds_to_within', () => {
    const biased = paramsOf(
      locationiqSearchUrl(BASE, {
        ...SUBMIT,
        bias: { center: { lng: -9.2, lat: 38.7 }, zoom: 12 },
      }),
    );
    const bounded = paramsOf(
      locationiqSearchUrl(BASE, {
        ...SUBMIT,
        within: { west: -9.3, south: 38.6, east: -9.1, north: 38.8 },
      }),
    );

    expect(biased.viewbox).toBe('-9.3716,38.5284,-9.0284,38.8716');
    expect(biased.bounded).toBeUndefined();
    expect(bounded).toMatchObject({ viewbox: '-9.3000,38.6000,-9.1000,38.8000', bounded: '1' });
  });

  it('filters_category_searches_with_tag_on_autocomplete', () => {
    const url = locationiqSearchUrl(BASE, { ...SUBMIT, categories: ['culture'] });

    expect(new URL(url).pathname).toBe('/v1/autocomplete');
    expect(paramsOf(url).tag).toBe(locationiqTags(['culture']).join(','));
  });
});

describe('locationiqTags', () => {
  it('turns_categories_into_class_type_pairs', () => {
    expect(locationiqTags(['food'])).toEqual([
      'amenity:restaurant',
      'amenity:fast_food',
      'amenity:food_court',
    ]);
    expect(locationiqTags(['sight'])).toContain('historic:*');
    expect(locationiqTags(['other'])).toEqual([]);
  });
});

describe('locationiqBrowseUrl', () => {
  it('browses_nearby_around_the_bias_centre', () => {
    const url = locationiqBrowseUrl(BASE, {
      ...SUBMIT,
      text: '',
      categories: ['food'],
      bias: { center: { lng: -9.2, lat: 38.7 }, zoom: 14 },
    });

    expect(url && new URL(url).pathname).toBe('/v1/nearby');
    expect(url && paramsOf(url)).toMatchObject({
      lat: '38.7000',
      lon: '-9.2000',
      tag: 'amenity:restaurant,amenity:fast_food,amenity:food_court',
      radius: '1221',
      limit: '6',
    });
  });

  it('has_nothing_to_browse_without_an_area', () => {
    expect(locationiqBrowseUrl(BASE, { ...SUBMIT, text: '', categories: ['food'] })).toBeNull();
  });
});

describe('locationiqReverseUrl and locationiqLookupUrls', () => {
  it('asks_nearby_for_everything_within_the_radius', () => {
    const url = locationiqReverseUrl(BASE, {
      point: { lng: -9.21, lat: 38.69 },
      locale: 'en',
      radiusMeters: 150,
      limit: 5,
    });

    expect(paramsOf(url)).toEqual({
      lat: '38.6900',
      lon: '-9.2100',
      tag: 'all',
      radius: '150',
      limit: '5',
      dedupe: '1',
    });
  });

  it('splits_lookups_into_sorted_batches_of_three', () => {
    const urls = locationiqLookupUrls(
      BASE,
      ['osm:W:4', 'osm:N:1', 'osm:R:3', 'osm:N:2', 'osm:N:1'],
      'pt-BR',
    );

    expect(urls.map((url) => paramsOf(url).osm_ids)).toEqual(['N1,N2,R3', 'W4']);
    expect(paramsOf(urls[0] ?? '')).toMatchObject({ format: 'json', 'accept-language': 'pt' });
  });

  it('appends_the_key_only_to_the_requested_url', () => {
    expect(withKey(`${BASE}v1/lookup?osm_ids=N1`, 'pk.a/b')).toBe(
      `${BASE}v1/lookup?osm_ids=N1&key=pk.a%2Fb`,
    );
  });
});

describe('parseLocationiqAnswer', () => {
  it('maps_a_search_answer_with_string_ids', () => {
    const answer = parseLocationiqAnswer(upstreamFixture('doc_locationiq_search'));

    expect(answer?.dropped).toBe(0);
    expect(answer?.places[0]).toMatchObject({
      key: 'osm:W:34633854',
      ref: { osmType: 'W', osmId: 34633854 },
      name: 'Empire State Building',
      category: 'sight',
      kind: 'poi',
      osmKey: 'tourism',
      osmValue: 'attraction',
      location: { lng: -73.98565890160751, lat: 40.74844205 },
      bbox: { south: 40.7479255, north: 40.7489585, west: -73.9865012, east: -73.9848166 },
      address: { houseNumber: '350', street: '5th Avenue', city: 'New York', countryCode: 'US' },
    });
    expect(answer?.places[0]?.label).toBe(
      '350, 5th Avenue, Manhattan Community Board 5, Manhattan, New York County, New York, New York, 10001, USA',
    );
  });

  it('uses_the_display_place_and_address_of_autocomplete', () => {
    const [place] =
      parseLocationiqAnswer(upstreamFixture('doc_locationiq_autocomplete'))?.places ?? [];

    expect(place?.name).toBe('Empire State Building');
    expect(place?.label).toBe(
      '350, 5th Avenue, Midtown South, New York City, New York, 10001, USA',
    );
  });

  it('accepts_the_numeric_ids_of_lookup', () => {
    const [place] = parseLocationiqAnswer(upstreamFixture('doc_locationiq_lookup'))?.places ?? [];

    expect(place?.key).toBe('osm:W:50637691');
    expect(place?.name).toBe('Brandenburger Tor');
  });

  it('accepts_a_single_object_and_maps_nearby_names', () => {
    const [nearby] = upstreamFixture('doc_locationiq_nearby') as unknown[];
    const answer = parseLocationiqAnswer(nearby);

    expect(answer?.places.map((place) => place.name)).toEqual(['Empire State Building']);
  });

  it('drops_items_without_an_osm_class_and_dedupes_keys', () => {
    const [first, second] = upstreamFixture('doc_locationiq_nearby') as Record<string, unknown>[];
    const answer = parseLocationiqAnswer([first, first, { ...second, class: undefined }]);

    expect(answer?.places).toHaveLength(1);
    expect(answer?.dropped).toBe(1);
  });

  it('refuses_an_error_object', () => {
    expect(parseLocationiqAnswer(upstreamFixture('doc_locationiq_error_404'))).toBeUndefined();
  });

  it('tells_streets_addresses_and_areas_apart', () => {
    const base = (upstreamFixture('doc_locationiq_nearby') as Record<string, unknown>[])[0];
    const kind = (cls: string, type: string) =>
      parseLocationiqAnswer([{ ...base, class: cls, type }])?.places[0]?.kind;

    expect(kind('highway', 'residential')).toBe('street');
    expect(kind('place', 'house')).toBe('address');
    expect(kind('place', 'city')).toBe('area');
    expect(kind('boundary', 'administrative')).toBe('area');
    expect(kind('amenity', 'cafe')).toBe('poi');
  });
});

describe('parseLocationiqAnswer on live answers (captured 2026-12-16)', () => {
  it('maps_torre_de_belem_from_search_as_a_sight', () => {
    const answer = parseLocationiqAnswer(upstreamFixture('locationiq_01_search_pt'));

    expect(answer?.dropped).toBe(0);
    expect(answer?.places[0]).toMatchObject({
      key: 'osm:W:24341353',
      name: 'Torre de Belém',
      category: 'sight',
      kind: 'poi',
      osmKey: 'building',
      osmValue: 'fort',
      address: { countryCode: 'PT' },
    });
  });

  it('maps_lisbon_from_autocomplete_as_an_area', () => {
    const [lisbon] =
      parseLocationiqAnswer(upstreamFixture('locationiq_02_autocomplete_en'))?.places ?? [];

    expect(lisbon).toMatchObject({ key: 'osm:R:5400890', name: 'Lisbon', kind: 'area' });
  });

  it('maps_every_nearby_item_around_belem', () => {
    const answer = parseLocationiqAnswer(upstreamFixture('locationiq_03_nearby_reverse'));

    expect(answer?.dropped).toBe(0);
    expect(answer?.places.length).toBeGreaterThan(0);
    expect(answer?.places.every((place) => place.key.startsWith('osm:'))).toBe(true);
  });

  it('maps_a_lookup_answer_with_string_ids', () => {
    const [place] = parseLocationiqAnswer(upstreamFixture('locationiq_04_lookup'))?.places ?? [];

    expect(place).toMatchObject({ key: 'osm:W:24341353', category: 'sight' });
  });

  it('refuses_the_404_body_of_a_search_with_no_match', () => {
    expect(parseLocationiqAnswer(upstreamFixture('locationiq_05_nothing'))).toBeUndefined();
  });
});
