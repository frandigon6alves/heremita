import { useFormatter, useTranslations } from 'next-intl';
import type { GeocodingFailure } from './geocoding-failure';

/** The visitor's own time zone: the app formats in UTC by default (request config). */
function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * The inline sentence for a known search failure, shared by the search field
 * and the "what's here" card; `undefined` for an unexpected one (the caller
 * shows its code and request id instead).
 */
export function useGeocodingFailureMessage(): (failure: GeocodingFailure) => string | undefined {
  const t = useTranslations('place-search.search');
  const format = useFormatter();
  return (failure) => {
    switch (failure.kind) {
      case 'busy':
        return t('busy');
      case 'quota':
        return failure.resumesAt === null
          ? t('quotaTomorrow')
          : t('quota', {
              time: format.dateTime(failure.resumesAt, {
                hour: '2-digit',
                minute: '2-digit',
                timeZone: browserTimeZone(),
              }),
            });
      case 'unavailable':
        return t('unavailable');
      case 'offline':
        return t('offline');
      case 'unexpected':
        return undefined;
    }
  };
}
