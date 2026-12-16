// `pnpm --filter @heremita/api test:live`: one real request per geocoding
// provider, with the real User-Agent and Referer, to confirm the adapters still
// match the live services. Manual only: never in CI, never in `pnpm test`.
// Nominatim is called only when NOMINATIM_ENABLED=true (OSMF policy); LocationIQ
// only when GEOCODING_PROVIDER=locationiq (its key comes from LOCATIONIQ_KEY).
import { Logger } from '@nestjs/common';
import { parseEnv } from '../../src/config/env.js';
import { SystemClock } from '../../src/core/clock/system-clock.js';
import type { PlaceResult } from '../../src/providers/core/contract.js';
import { OutboundClient } from '../../src/providers/core/outbound.js';
import { LocationiqGeocoder } from '../../src/providers/locationiq/locationiq.geocoder.js';
import { NominatimGeocoder } from '../../src/providers/nominatim/nominatim.geocoder.js';
import { PhotonGeocoder } from '../../src/providers/photon/photon.geocoder.js';

const env = parseEnv(process.env);
const logger = new Logger('test:live');
const outbound = new OutboundClient({
  publicSiteUrl: env.PUBLIC_SITE_URL,
  clock: new SystemClock(),
  logger,
});
const noCache = { remember: <T>(_key: string, _schema: unknown, load: () => Promise<T>) => load() };

function report(provider: string, places: readonly PlaceResult[]): void {
  const first = places[0];
  const line = first ? `${first.key} ${first.name} (${first.category})` : 'no result';
  process.stdout.write(`${provider}: ${places.length} result(s); first: ${line}\n`);
}

/** Every endpoint the adapter uses, once: Search, Autocomplete, Nearby (reverse), Lookup. */
async function checkLocationiq(): Promise<void> {
  if (!env.LOCATIONIQ_URL || !env.LOCATIONIQ_KEY) {
    throw new Error('Set LOCATIONIQ_URL and LOCATIONIQ_KEY to run the LocationIQ check');
  }
  const locationiq = new LocationiqGeocoder({
    locationiqUrl: env.LOCATIONIQ_URL,
    apiKey: env.LOCATIONIQ_KEY,
    outbound,
    cache: noCache,
  });
  const lisbon = { lng: -9.1393, lat: 38.7223 };
  report(
    'locationiq search',
    await locationiq.search({
      text: 'Torre de Belém',
      locale: 'pt-BR',
      intent: 'submit',
      limit: 3,
    }),
  );
  report(
    'locationiq autocomplete',
    await locationiq.search({
      text: 'Lisbo',
      locale: 'pt-BR',
      intent: 'autocomplete',
      bias: { center: lisbon, zoom: 6 },
      limit: 3,
    }),
  );
  report(
    'locationiq reverse (nearby)',
    await locationiq.reverse({
      point: { lng: -9.2159, lat: 38.6916 },
      locale: 'pt-BR',
      radiusMeters: 150,
      limit: 5,
    }),
  );
  report('locationiq lookup', await locationiq.lookup(['osm:W:24341353'], 'pt-BR'));
}

async function main(): Promise<void> {
  if (env.GEOCODING_PROVIDER === 'locationiq') {
    await checkLocationiq();
  }
  if (!env.PHOTON_URL) {
    if (env.GEOCODING_PROVIDER === 'locationiq') {
      process.stdout.write('photon: skipped (PHOTON_URL is not set)\n');
      return;
    }
    throw new Error('Set PHOTON_URL to run the live check');
  }
  const photon = new PhotonGeocoder({ photonUrl: env.PHOTON_URL, outbound, cache: noCache });
  report(
    'photon search',
    await photon.search({
      text: 'Museu de Arte de São Paulo',
      locale: 'pt-BR',
      intent: 'submit',
      limit: 3,
    }),
  );

  if (!env.NOMINATIM_ENABLED || !env.NOMINATIM_URL) {
    process.stdout.write('nominatim: skipped (NOMINATIM_ENABLED is not true)\n');
    return;
  }
  const nominatim = new NominatimGeocoder({
    nominatimUrl: env.NOMINATIM_URL,
    outbound,
    cache: noCache,
  });
  report('nominatim lookup', await nominatim.lookup(['osm:W:1370081491'], 'pt-BR'));
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
