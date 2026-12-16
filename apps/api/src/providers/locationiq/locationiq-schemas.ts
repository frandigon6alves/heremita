// The parts of LocationIQ answers (v1: Search `format=json`, Autocomplete,
// Lookup, Nearby) Heremita relies on. Ids and coordinates arrive as strings on
// most endpoints and as numbers on Lookup, so both are accepted.
import { z } from 'zod';

const numeric = (min: number, max: number) =>
  z.union([z.string(), z.number()]).transform(Number).pipe(z.number().min(min).max(max));

export const locationiqPlaceSchema = z.object({
  osm_type: z.enum(['node', 'way', 'relation']),
  osm_id: z.union([z.string(), z.number()]).transform(Number).pipe(z.int().positive()),
  lat: numeric(-90, 90),
  lon: numeric(-180, 180),
  /** OSM class (key), e.g. `tourism`. */
  class: z.string().min(1),
  /** OSM type (value), e.g. `attraction`. */
  type: z.string().min(1),
  /** Nearby only. */
  name: z.string().optional(),
  display_name: z.string(),
  /** Autocomplete only. */
  display_place: z.string().optional(),
  /** Autocomplete only. */
  display_address: z.string().optional(),
  address: z.record(z.string(), z.string()).optional(),
  /** `[south, north, west, east]`. */
  boundingbox: z
    .tuple([numeric(-90, 90), numeric(-90, 90), numeric(-180, 180), numeric(-180, 180)])
    .optional(),
});
export type LocationiqPlace = z.infer<typeof locationiqPlaceSchema>;

/** Most endpoints answer a list; a single object is accepted too. Items are checked one by one. */
export const locationiqAnswerSchema = z.union([
  z.array(z.unknown()),
  z
    .record(z.string(), z.unknown())
    .refine((value) => 'osm_id' in value)
    .transform((value) => [value]),
]);
