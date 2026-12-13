import type { Place } from '../../models/journey';
import { AppError, fetchJson } from '../../utils/errors';
import { isLatin, parseQuery } from './text';
import { foldVi, formerProvince, matchesQualifiers, splitQuery } from './vietnam';
import type { GeocodeQuery, GeocodingProvider } from './types';

/**
 * Open-Meteo geocoding (GeoNames data) — keyless, CORS-enabled, fast. Cities, towns and regions
 * only (no streets or landmarks; Photon covers those). language=vi gives Vietnamese names with
 * diacritics ("Quy Nhơn") and Vietnamese exonyms for the rest ("Bangkok, Thái Lan"), all Latin.
 */
const ENDPOINT = 'https://geocoding-api.open-meteo.com/v1/search';

interface OpenMeteoResult {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  country?: string;
  country_code?: string;
  admin1?: string;
  admin2?: string;
  feature_code?: string;
  population?: number;
}

/** GeoNames feature class → prominence: capitals and provincial seats first, unnamed hamlets last. */
const FEATURE_IMPORTANCE: Record<string, number> = {
  PPLC: 1, PPLA: 0.95, ADM1: 0.9, PPLA2: 0.8, ADM2: 0.7, PPLA3: 0.6, PPLA4: 0.5, ISL: 0.5, ADM3: 0.45,
};

function importanceOf(r: OpenMeteoResult): number {
  const byFeature = FEATURE_IMPORTANCE[r.feature_code ?? ''] ?? 0.15;
  const pop = r.population ?? 0;
  const byPopulation = pop >= 1_000_000 ? 1 : pop >= 100_000 ? 0.8 : pop >= 20_000 ? 0.6 : pop >= 2_000 ? 0.35 : 0;
  return Math.max(byFeature, byPopulation);
}

export class OpenMeteoGeocodingProvider implements GeocodingProvider {
  readonly id = 'open-meteo';

  async search({ text, limit = 6, signal }: GeocodeQuery): Promise<Place[]> {
    // It matches a place *name* only: "Bangkok thái lan" becomes name=Bangkok + countryCode=TH,
    // and "Phú Yên, Đắk Lắk, Việt Nam" name=Phú Yên, ranked by province Đắk Lắk, in VN.
    const { place, country } = parseQuery(text);
    const { name, qualifiers, vietnam } = splitQuery(place);
    if (name.length < 2) return [];
    const countryCode = country?.iso ?? (vietnam ? 'VN' : undefined);

    // A province merged away in 2025 ("Phú Yên") means its old capital, unless the query
    // places it somewhere else ("Phú Yên, Gia Lai" is the hamlet).
    const former = !countryCode || countryCode === 'VN' ? formerProvince(name) : null;
    const formerFits = !!former && (qualifiers.length === 0 || matchesQualifiers([former.now, former.name], qualifiers));

    const [results, capitals] = await Promise.all([
      this.query(name, limit + (qualifiers.length > 0 ? 6 : 0), countryCode, signal),
      formerFits ? this.query(former.capital, 4, 'VN', signal) : Promise.resolve([]),
    ]);

    let places = results.filter((r) => isLatin(r.name)).map(toPlace);
    if (qualifiers.length > 0) {
      // Matches inside the named province first; keep the rest (the data may lag behind reality).
      const fits = results.filter((r) => isLatin(r.name)).map((r) => matchesQualifiers([r.admin1, r.admin2, r.country], qualifiers));
      places = [...places.filter((_, i) => fits[i]), ...places.filter((_, i) => !fits[i])];
    }
    const capital = capitals.find((r) => /^PPLA/.test(r.feature_code ?? '')) ?? capitals[0];
    if (former && formerFits && capital) {
      places.unshift({
        id: `vn-former:${foldVi(former.name)}`,
        name: former.name,
        displayName: `${former.name} (${former.capital}), ${former.now}, Việt Nam`,
        latitude: capital.latitude,
        longitude: capital.longitude,
        importance: 0.9,
      });
    }
    return places.slice(0, limit);
  }

  private async query(name: string, count: number, countryCode: string | undefined, signal?: AbortSignal) {
    const params = new URLSearchParams({ name, count: String(count), language: 'vi', format: 'json' });
    if (countryCode) params.set('countryCode', countryCode);
    const data = await fetchJson<{ results?: OpenMeteoResult[] }>(`${ENDPOINT}?${params}`, {
      signal,
      timeoutMs: 6_000,
      onTimeout: new AppError('geocoding-failed', 'Location search timed out. Try again.'),
      onNetwork: new AppError('geocoding-failed', 'Could not reach the location search service.'),
    });
    return data.results ?? [];
  }
}

function toPlace(r: OpenMeteoResult): Place {
  const context = [r.admin1, r.country].filter((part): part is string => isLatin(part) && part !== r.name);
  return {
    id: `gn:${r.id}`,
    name: r.name,
    displayName: [r.name, ...context].join(', '),
    latitude: r.latitude,
    longitude: r.longitude,
    importance: importanceOf(r),
  };
}
