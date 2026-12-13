import type { Place } from '../../models/journey';
import { haversineDistance } from '../../engine/route/geo';
import { AppError } from '../../utils/errors';
import { OpenMeteoGeocodingProvider } from './openMeteo';
import { PhotonGeocodingProvider } from './photon';
import type { GeocodeQuery, GeocodingProvider } from './types';

export type { GeocodeQuery, GeocodingProvider } from './types';

/**
 * Sources in display order: Open-Meteo answers fast with cities and towns; Photon adds streets,
 * landmarks and POIs (and is the free service most likely to be slow).
 */
const PROVIDERS: GeocodingProvider[] = [new OpenMeteoGeocodingProvider(), new PhotonGeocodingProvider()];

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/^(thanh pho|tinh|city of)\s+/, '')
    .trim();

/** Same place from two sources: matching name (ignoring accents/"Thành phố") within 5 km. */
function isDuplicate(a: Place, b: Place): boolean {
  const near = haversineDistance([a.longitude, a.latitude], [b.longitude, b.latitude]) < 5_000;
  const na = fold(a.name);
  const nb = fold(b.name);
  return near && (na === nb || na.includes(nb) || nb.includes(na));
}

function mergeResults(lists: (Place[] | undefined)[], limit: number): Place[] {
  const out: Place[] = [];
  for (const list of lists) {
    for (const place of list ?? []) {
      if (!out.some((p) => isDuplicate(p, place))) out.push(place);
    }
  }
  return out.slice(0, limit);
}

/**
 * Query every source in parallel and report merged results as each one answers, so a slow
 * source never holds back a fast one. Rejects only if every source fails.
 */
export async function searchPlaces(
  query: GeocodeQuery,
  onResults: (places: Place[], pending: boolean) => void,
): Promise<Place[]> {
  const limit = query.limit ?? 6;
  const lists: (Place[] | undefined)[] = PROVIDERS.map(() => undefined);
  const errors: unknown[] = [];
  let remaining = PROVIDERS.length;

  await Promise.all(
    PROVIDERS.map((provider, i) =>
      provider
        .search({ ...query, limit })
        .then((places) => {
          lists[i] = places;
        })
        .catch((err) => {
          if (query.signal?.aborted) throw err;
          errors.push(err);
        })
        .finally(() => {
          remaining--;
          if (!query.signal?.aborted) onResults(mergeResults(lists, limit), remaining > 0);
        }),
    ),
  );

  if (errors.length === PROVIDERS.length) {
    throw errors.find((e) => e instanceof AppError) ?? errors[0];
  }
  return mergeResults(lists, limit);
}

/**
 * Several candidates from every source, for picking without a person in the loop (Excel import).
 * Unlike `searchPlaces`, one source's results can't crowd the others out of the list.
 */
export async function searchCandidates(query: GeocodeQuery & { perSource?: number }): Promise<Place[]> {
  const perSource = query.perSource ?? 5;
  const settled = await Promise.allSettled(PROVIDERS.map((p) => p.search({ ...query, limit: perSource })));
  if (query.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const lists = settled.map((r) => (r.status === 'fulfilled' ? r.value : undefined));
  if (lists.every((l) => l === undefined)) {
    const errors = settled.map((r) => (r.status === 'rejected' ? r.reason : null));
    throw errors.find((e) => e instanceof AppError) ?? errors[0];
  }
  // Interleave sources so each one's best answer ranks near the top.
  const interleaved: (Place[] | undefined)[] = [];
  for (let i = 0; i < perSource; i++) interleaved.push(lists.flatMap((l) => (l?.[i] ? [l[i]!] : [])));
  return mergeResults(interleaved, perSource * PROVIDERS.length);
}

/** One-shot search over all sources (no streaming). */
export const geocoder: GeocodingProvider = {
  id: 'combined',
  search: (query) => searchPlaces(query, () => {}),
};
