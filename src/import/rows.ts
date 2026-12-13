import { formatClock, parseClock } from '../engine/animation/clock';
import type { Place } from '../models/journey';
import { TRANSPORT_MODES, type TransportMode } from '../models/transport';

/**
 * Pure parsing for the Excel trip template: cell values in, validated trips out. Kept free of
 * ExcelJS so it is cheap to test; `template.ts` feeds it raw cell values.
 */

/** What the template's dropdown offers, per mode: "Ô tô (Car)". */
export const TRANSPORT_CHOICES: Record<TransportMode, string> = {
  car: 'Ô tô (Car)',
  motorcycle: 'Xe máy (Motorbike)',
  bicycle: 'Xe đạp (Bicycle)',
  walking: 'Đi bộ (Walking)',
  train: 'Tàu hỏa (Train)',
  airplane: 'Máy bay (Airplane)',
};

/** Accepted spellings, accent- and case-insensitive, so hand-typed values work too. */
const TRANSPORT_ALIASES: Record<TransportMode, string[]> = {
  car: ['car', 'o to', 'oto', 'xe hoi', 'xe o to', 'taxi', 'bus', 'xe buyt', 'xe khach'],
  motorcycle: ['motorbike', 'motorcycle', 'xe may', 'moto', 'scooter'],
  bicycle: ['bicycle', 'bike', 'xe dap', 'cycling'],
  walking: ['walking', 'walk', 'di bo', 'foot', 'on foot'],
  train: ['train', 'tau hoa', 'tau', 'rail', 'railway', 'xe lua'],
  airplane: ['airplane', 'plane', 'flight', 'may bay', 'air', 'fly'],
};

export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

export function parseTransport(text: string): TransportMode | null {
  const value = fold(text);
  if (!value) return null;
  for (const mode of TRANSPORT_MODES) {
    if (fold(TRANSPORT_CHOICES[mode]) === value) return mode;
  }
  // "Ô tô (Car)" edited by hand, "Máy bay" alone, "Car" alone…
  const words = value.replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
  for (const mode of TRANSPORT_MODES) {
    if (TRANSPORT_ALIASES[mode].some((a) => words === a || words.startsWith(`${a} `) || words.endsWith(` ${a}`))) return mode;
  }
  return null;
}

/** Excel stores dates as days since 1899-12-30 (the 1900 leap-year bug folded in). */
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
const DAY_MS = 86_400_000;

/** Unwrap ExcelJS cell values: rich text, formulas, hyperlinks, errors. */
export function unwrapCell(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value;
  if (typeof value === 'object') {
    const v = value as { richText?: { text: string }[]; result?: unknown; text?: unknown; error?: unknown };
    if (Array.isArray(v.richText)) return v.richText.map((r) => r.text).join('');
    if ('result' in v) return unwrapCell(v.result);
    if (typeof v.text === 'string') return v.text;
    if ('error' in v) return null;
  }
  return value;
}

export function cellText(value: unknown): string {
  const v = unwrapCell(value);
  if (v === null) return '';
  if (v instanceof Date) return v.toISOString();
  return String(v).trim();
}

/** A clock time: "8:30", "08h30", "8h", an Excel time (fraction of a day) or a Date. → "HH:MM" */
export function cellClock(value: unknown): string | null | 'invalid' {
  const v = unwrapCell(value);
  if (v === null || v === '') return null;
  if (v instanceof Date) return formatClock(v.getUTCHours() * 60 + v.getUTCMinutes() + Math.round(v.getUTCSeconds() / 60));
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v < 0) return 'invalid';
    return formatClock(Math.round((v % 1) * 1440));
  }
  const text = String(v).trim().toLowerCase();
  if (!text) return null;
  const m = /^(\d{1,2})\s*(?::|h|g|\.)\s*(\d{1,2})?\s*(?:p|m|phút)?$/.exec(text);
  if (m) {
    const clock = `${m[1]}:${(m[2] ?? '0').padStart(2, '0')}`;
    if (parseClock(clock) !== null) return formatClock(parseClock(clock)!);
  }
  return 'invalid';
}

/** A month: "10/2025", "2025-10", "1/10/2025", an Excel date serial or a Date. → "YYYY-MM" */
export function cellMonth(value: unknown): string | null | 'invalid' {
  const v = unwrapCell(value);
  if (v === null || v === '') return null;
  const ym = (y: number, m: number) =>
    y >= 1900 && y <= 2200 && m >= 1 && m <= 12 ? `${y}-${String(m).padStart(2, '0')}` : 'invalid';
  if (v instanceof Date) return ym(v.getUTCFullYear(), v.getUTCMonth() + 1);
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v < 1) return 'invalid';
    const d = new Date(EXCEL_EPOCH + Math.floor(v) * DAY_MS);
    return ym(d.getUTCFullYear(), d.getUTCMonth() + 1);
  }
  const text = String(v).trim();
  if (!text) return null;
  let m = /^(\d{1,2})\s*[/.-]\s*(\d{4})$/.exec(text); // 10/2025
  if (m) return ym(Number(m[2]), Number(m[1]));
  m = /^(\d{4})\s*[/.-]\s*(\d{1,2})(?:\s*[/.-]\s*\d{1,2})?$/.exec(text); // 2025-10, 2025-10-01
  if (m) return ym(Number(m[1]), Number(m[2]));
  m = /^(\d{1,2})\s*[/.-]\s*(\d{1,2})\s*[/.-]\s*(\d{4})$/.exec(text); // 01/10/2025 (day first)
  if (m) return ym(Number(m[3]), Number(m[2]));
  return 'invalid';
}

/** "16.0544, 108.2022" typed as a place: latitude, longitude. */
export function parseCoordinates(text: string): { latitude: number; longitude: number } | null {
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(text);
  if (!m) return null;
  const latitude = Number(m[1]);
  const longitude = Number(m[2]);
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  return { latitude, longitude };
}

export interface TripRow {
  /** Spreadsheet row number, for messages ("row 4"). */
  row: number;
  from: string;
  to: string;
  transport: TransportMode;
  /** "YYYY-MM" or null. */
  date: string | null;
  /** "HH:MM" or null. */
  depart: string | null;
  arrive: string | null;
  /** Problems that stop the row from being used. */
  errors: string[];
  /** Things we fixed up or guessed; the row is still usable. */
  warnings: string[];
}

/** Raw cells of one template row, in column order: from, to, transport, date, depart, arrive. */
export type RawRow = { row: number; cells: unknown[] };

export function parseRows(raw: RawRow[]): TripRow[] {
  const trips: TripRow[] = [];
  for (const { row, cells } of raw) {
    const [fromCell, toCell, transportCell, dateCell, departCell, arriveCell] = cells;
    const from = cellText(fromCell);
    const to = cellText(toCell);
    const transportText = cellText(transportCell);
    const dateValue = cellMonth(dateCell);
    const depart = cellClock(departCell);
    const arrive = cellClock(arriveCell);
    // A row with nothing in it is just the end of the list (or a gap); skip it silently.
    if (!from && !to && !transportText && dateValue === null && depart === null && arrive === null) continue;

    const errors: string[] = [];
    const warnings: string[] = [];
    if (!from) errors.push('Missing origin (Điểm đi)');
    if (!to) errors.push('Missing destination (Điểm đến)');
    if (from && to && fold(from) === fold(to)) errors.push('Origin and destination are the same');

    let transport = parseTransport(transportText);
    if (!transport) {
      if (transportText) errors.push(`Unknown transport “${transportText}”`);
      else warnings.push('No transport chosen — using car');
      transport = transport ?? 'car';
    }
    if (dateValue === 'invalid') errors.push(`Date “${cellText(dateCell)}” is not MM/YYYY`);
    if (depart === 'invalid') errors.push(`Departure “${cellText(departCell)}” is not HH:MM`);
    if (arrive === 'invalid') errors.push(`Arrival “${cellText(arriveCell)}” is not HH:MM`);

    trips.push({
      row,
      from,
      to,
      transport,
      date: dateValue === 'invalid' ? null : dateValue,
      depart: depart === 'invalid' ? null : depart,
      arrive: arrive === 'invalid' ? null : arrive,
      errors,
      warnings,
    });
  }
  return trips;
}

/** Great-circle distance, km. */
function distanceKm(a: Place, b: Place): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLng = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLng / 2) ** 2;
  return 12_742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Costs, in km of extra travel they are worth: each step down the result list, and being obscure
 * (importance 0, a hamlet) rather than prominent (1, a city). Without the second, a cluster of
 * same-named hamlets would always win simply by lying close together.
 */
const RANK_PENALTY_KM = 25;
const OBSCURITY_PENALTY_KM = 600;
const priorCost = (p: Place, rank: number) => rank * RANK_PENALTY_KM + (1 - (p.importance ?? 0.5)) * OBSCURITY_PENALTY_KM;

/**
 * Pick one candidate per place name. Search results alone are ambiguous ("Ninh Bình" is a city
 * and a dozen hamlets), so take the top result unless one further down makes the whole journey
 * far more plausible (shorter). Solved exactly along the chain of stops (Viterbi);
 * `fixed` holds the user's own picks. Returns the chosen index per place key (folded name).
 */
export function choosePlaces(
  trips: TripRow[],
  candidates: Record<string, Place[]>,
  fixed: Record<string, number> = {},
): Record<string, number> {
  const options = (k: string) => {
    const list = candidates[k] ?? [];
    return k in fixed ? [fixed[k]!] : list.map((_, i) => i);
  };
  // The journey as a chain of place keys: from₀ to₀ from₁ to₁ …, consecutive repeats collapsed.
  const chain: string[] = [];
  for (const t of trips) {
    for (const k of [fold(t.from), fold(t.to)]) {
      if (candidates[k]?.length && chain[chain.length - 1] !== k) chain.push(k);
    }
  }

  const choice: Record<string, number> = {};
  if (chain.length > 0) {
    // cost[i][c]: cheapest chain ending with candidate c at position i; from[i][c]: its predecessor.
    const cost: Map<number, number>[] = [];
    const from: Map<number, number>[] = [];
    chain.forEach((k, i) => {
      const here = new Map<number, number>();
      const back = new Map<number, number>();
      for (const c of options(k)) {
        const penalty = k in fixed ? 0 : priorCost(candidates[k]![c]!, c);
        if (i === 0) {
          here.set(c, penalty);
          continue;
        }
        const prevKey = chain[i - 1]!;
        let best = Infinity;
        let arg = -1;
        for (const [p, pc] of cost[i - 1]!) {
          const total = pc + distanceKm(candidates[prevKey]![p]!, candidates[k]![c]!);
          if (total < best) {
            best = total;
            arg = p;
          }
        }
        here.set(c, best + penalty);
        back.set(c, arg);
      }
      cost.push(here);
      from.push(back);
    });

    // Walk back from the cheapest end. A name met twice (a round trip) keeps its first pick.
    let c = [...cost[chain.length - 1]!].reduce((a, b) => (b[1] < a[1] ? b : a))[0];
    const picks: number[] = [];
    for (let i = chain.length - 1; i >= 0; i--) {
      picks[i] = c;
      c = from[i]!.get(c) ?? 0;
    }
    chain.forEach((k, i) => {
      if (!(k in choice)) choice[k] = picks[i]!;
    });
  }
  for (const k of Object.keys(candidates)) choice[k] ??= fixed[k] ?? 0;
  return choice;
}

/** One leg of the imported journey: a trip from the sheet, or a link the sheet left implicit. */
export interface PlannedLeg {
  kind: 'trip' | 'connector';
  /** Index into the trips array (for a connector: the trip it leads into). */
  trip: number;
  origin: Place;
  destination: Place;
  transport: TransportMode;
  date: string | null;
  depart: string | null;
  arrive: string | null;
}

/** Same place for the purpose of chaining: within ~300 m. */
export function samePlace(a: Place, b: Place): boolean {
  const dLat = (a.latitude - b.latitude) * 111_000;
  const dLng = (a.longitude - b.longitude) * 111_000 * Math.cos((a.latitude * Math.PI) / 180);
  return Math.hypot(dLat, dLng) < 300;
}

/**
 * A journey is one chain of stops. When a trip doesn't start where the previous one ended, a
 * connecting leg (with the next trip's transport) links them, so nothing is silently dropped.
 */
export function planLegs(trips: TripRow[], places: { origin: Place; destination: Place }[]): PlannedLeg[] {
  const legs: PlannedLeg[] = [];
  trips.forEach((trip, i) => {
    const { origin, destination } = places[i]!;
    const previous = legs[legs.length - 1];
    if (previous && !samePlace(previous.destination, origin)) {
      legs.push({
        kind: 'connector',
        trip: i,
        origin: previous.destination,
        destination: origin,
        transport: trip.transport,
        date: trip.date,
        depart: null,
        arrive: null,
      });
    }
    legs.push({
      kind: 'trip',
      trip: i,
      // Chain onto the exact previous stop, so the Vệt doesn't jump a few metres.
      origin: previous && samePlace(previous.destination, origin) ? previous.destination : origin,
      destination,
      transport: trip.transport,
      date: trip.date,
      depart: trip.depart,
      arrive: trip.arrive,
    });
  });
  return legs;
}
