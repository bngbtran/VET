import { createJourney } from '../models/factory';
import type { Journey, JourneySegment, Place, Route } from '../models/journey';
import { MAX_DURATION } from '../models/video';
import { searchCandidates } from '../providers/geocoding';
import { getRoute } from '../providers/routing';
import { withDefaultTimes } from '../stores/journeyStore';
import { describeError } from '../utils/errors';
import { createId } from '../utils/id';
import { fold, parseCoordinates, type PlannedLeg } from './rows';

/** Run `task` over `items` with at most `limit` in flight — the free services shed bursts. */
export async function runLimited<T>(items: T[], limit: number, task: (item: T, index: number) => Promise<void>, signal?: AbortSignal) {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !signal?.aborted) {
      const i = next++;
      await task(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

export type Lookup<T> = { state: 'pending' } | { state: 'ok'; value: T } | { state: 'error'; message: string };

/** Key for a place name, so “Đà Nẵng” and “da nang” are looked up once. */
export const placeKey = (text: string) => fold(text);

/** Places a sheet's text could mean, best guess first. Coordinates mean exactly one place. */
export async function geocodeCandidates(text: string, signal: AbortSignal): Promise<Place[]> {
  const coords = parseCoordinates(text);
  if (coords) {
    const label = `${coords.latitude.toFixed(4)}, ${coords.longitude.toFixed(4)}`;
    return [{ id: createId('pt'), name: label, displayName: label, ...coords }];
  }
  const places = await searchCandidates({ text, signal });
  if (places.length === 0) {
    throw new Error(`No place called “${text}” was found. Add a province or country, e.g. “${text}, Việt Nam”.`);
  }
  return places;
}

export async function routeLeg(leg: PlannedLeg, signal: AbortSignal): Promise<Route> {
  try {
    return await getRoute({ origin: leg.origin, destination: leg.destination, transport: leg.transport, signal });
  } catch (err) {
    throw new Error(describeError(err), { cause: err });
  }
}

/**
 * The finished journey: every leg already routed, clock times filled in where the sheet left
 * them empty, and a video long enough that each leg gets a few seconds.
 */
export function buildJourney(name: string, legs: PlannedLeg[], routes: Route[]): Journey {
  const journey = createJourney();
  journey.name = name;
  journey.date = legs.find((l) => l.date)?.date ?? null;

  // Each stop gets its own id: a place visited twice (a round trip) is still two stops.
  const stops: Place[] = [];
  const stopAt = (place: Place) => {
    const stop: Place = { ...place, id: `${place.id}#${stops.length}` };
    delete stop.importance; // a search-time hint, not part of the saved journey
    stops.push(stop);
    return stop;
  };
  let origin = stopAt(legs[0]!.origin);
  const segments: JourneySegment[] = [];
  legs.forEach((leg, i) => {
    const destination = stopAt(leg.destination);
    const draft: JourneySegment = {
      id: createId('s'),
      origin,
      destination,
      transport: leg.transport,
      startTime: leg.depart,
      endTime: leg.arrive,
      route: routes[i]!,
      date: leg.date && leg.date !== journey.date ? leg.date : null,
      color: null,
      videoDuration: null,
    };
    segments.push(withDefaultTimes(draft, segments[segments.length - 1]));
    origin = destination;
  });

  journey.stops = stops;
  journey.segments = segments;
  journey.videoSettings.duration = Math.min(MAX_DURATION, Math.max(journey.videoSettings.duration, Math.round(4 + legs.length * 4)));
  return journey;
}
