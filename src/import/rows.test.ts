import { describe, expect, it } from 'vitest';
import type { Place } from '../models/journey';
import { cellClock, cellMonth, choosePlaces, parseCoordinates, parseRows, parseTransport, planLegs, TRANSPORT_CHOICES } from './rows';

const place = (name: string, latitude: number, longitude: number, importance?: number): Place => ({
  id: name,
  name,
  displayName: name,
  latitude,
  longitude,
  importance,
});

describe('parseTransport', () => {
  it('reads the dropdown values', () => {
    for (const [mode, label] of Object.entries(TRANSPORT_CHOICES)) expect(parseTransport(label)).toBe(mode);
  });
  it('reads hand-typed Vietnamese and English', () => {
    expect(parseTransport('máy bay')).toBe('airplane');
    expect(parseTransport('Xe Máy')).toBe('motorcycle');
    expect(parseTransport('Car')).toBe('car');
    expect(parseTransport('tàu hỏa')).toBe('train');
    expect(parseTransport('rocket')).toBeNull();
  });
});

describe('cells', () => {
  it('parses clock times in several shapes', () => {
    expect(cellClock('8:30')).toBe('08:30');
    expect(cellClock('8h')).toBe('08:00');
    expect(cellClock('14h45')).toBe('14:45');
    expect(cellClock(0.5)).toBe('12:00');
    expect(cellClock(new Date(Date.UTC(1899, 11, 30, 7, 15)))).toBe('07:15');
    expect(cellClock('')).toBeNull();
    expect(cellClock('25:00')).toBe('invalid');
  });
  it('parses months in several shapes', () => {
    expect(cellMonth('10/2025')).toBe('2025-10');
    expect(cellMonth('2025-03')).toBe('2025-03');
    expect(cellMonth('01/10/2025')).toBe('2025-10');
    expect(cellMonth(new Date(Date.UTC(2025, 9, 1)))).toBe('2025-10');
    expect(cellMonth(45931)).toBe('2025-10'); // Excel serial for 2025-10-01
    expect(cellMonth('13/2025')).toBe('invalid');
    expect(cellMonth({ richText: [{ text: '11/2024' }] })).toBe('2024-11');
  });
  it('parses coordinates', () => {
    expect(parseCoordinates('16.054, 108.202')).toEqual({ latitude: 16.054, longitude: 108.202 });
    expect(parseCoordinates('Đà Nẵng')).toBeNull();
  });
});

describe('parseRows', () => {
  it('skips empty rows and reports problems per row', () => {
    const trips = parseRows([
      { row: 2, cells: ['Hà Nội', 'Huế', TRANSPORT_CHOICES.train, '10/2025', '07:00', null] },
      { row: 3, cells: [null, null, null, null, null, null] },
      { row: 4, cells: ['Huế', '', 'Ô tô (Car)', 'soon', null, null] },
      { row: 5, cells: ['Huế', 'Đà Nẵng', null, null, null, null] },
    ]);
    expect(trips.map((t) => t.row)).toEqual([2, 4, 5]);
    expect(trips[0]).toMatchObject({ transport: 'train', date: '2025-10', depart: '07:00', arrive: null, errors: [] });
    expect(trips[1]!.errors).toHaveLength(2);
    expect(trips[2]).toMatchObject({ transport: 'car', errors: [] });
    expect(trips[2]!.warnings).toHaveLength(1);
  });
});

describe('choosePlaces', () => {
  const trips = parseRows([
    { row: 2, cells: ['Hà Nội', 'Ninh Bình', 'car'] },
    { row: 3, cells: ['Ninh Bình', 'Huế', 'train'] },
  ]);
  const candidates = {
    'ha noi': [place('Hà Nội', 21.03, 105.85, 1), place('Hà Nội hamlet', 15.7, 108.0, 0.15)],
    // The first matches are hamlets (one right by a Hà Nội hamlet near Huế); the city is third.
    'ninh binh': [
      place('Ninh Bình hamlet', 15.7, 108.02, 0.15),
      place('Ninh Bình hamlet 2', 12.48, 109.07, 0.15),
      place('Ninh Bình', 20.25, 105.97, 0.8),
    ],
    hue: [place('Huế', 16.46, 107.6, 1)],
  };

  it('prefers the match that makes the journey plausible', () => {
    const choice = choosePlaces(trips, candidates);
    expect(choice).toEqual({ 'ha noi': 0, 'ninh binh': 2, hue: 0 });
  });
  it('keeps top results when nothing is far off', () => {
    const near = { ...candidates, 'ninh binh': [place('Ninh Bình', 20.25, 105.97), place('Other', 20.2, 105.9)] };
    expect(choosePlaces(trips, near)['ninh binh']).toBe(0);
  });
  it('respects the user’s own pick', () => {
    expect(choosePlaces(trips, candidates, { 'ninh binh': 1 })['ninh binh']).toBe(1);
  });
});

describe('planLegs', () => {
  const hn = place('Hà Nội', 21.03, 105.85);
  const hue = place('Huế', 16.46, 107.59);
  const dn = place('Đà Nẵng', 16.05, 108.2);
  const hcm = place('HCM', 10.82, 106.63);
  const trips = parseRows([
    { row: 2, cells: ['Hà Nội', 'Huế', 'train'] },
    { row: 3, cells: ['Huế', 'Đà Nẵng', 'car'] },
    { row: 4, cells: ['TP HCM', 'Hà Nội', 'airplane'] },
  ]);

  it('chains trips and adds a connecting leg where the sheet skips one', () => {
    const legs = planLegs(trips, [
      { origin: hn, destination: hue },
      { origin: { ...hue, id: 'other' }, destination: dn },
      { origin: hcm, destination: hn },
    ]);
    expect(legs.map((l) => `${l.kind}:${l.origin.name}>${l.destination.name}:${l.transport}`)).toEqual([
      'trip:Hà Nội>Huế:train',
      'trip:Huế>Đà Nẵng:car',
      'connector:Đà Nẵng>HCM:airplane',
      'trip:HCM>Hà Nội:airplane',
    ]);
    // The second trip starts on the exact stop the first ended on.
    expect(legs[1]!.origin).toBe(legs[0]!.destination);
  });
});
