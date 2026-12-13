import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { formatDistance } from '../../engine/animation/state';
import { buildJourney, geocodeCandidates, placeKey, routeLeg, runLimited, type Lookup } from '../../import/resolve';
import { choosePlaces, planLegs, samePlace, type PlannedLeg, type TripRow } from '../../import/rows';
import type { Place, Route } from '../../models/journey';
import { TRANSPORT } from '../../models/transport';
import { journeyActions } from '../../stores/journeyStore';
import { rememberLast, saveProject } from '../../stores/projectsDb';
import { uiActions } from '../../stores/uiStore';
import { download } from '../../utils/download';
import { describeError, isAbortError } from '../../utils/errors';
import { Button } from '../ui/controls';
import { CloseIcon, DownloadIcon, SpinnerIcon, TransportIcon } from '../ui/icons';

interface Review {
  fileName: string;
  trips: TripRow[];
  /** Geocoding candidates by place key (folded name). */
  places: Record<string, Lookup<Place[]>>;
  /** Candidate picked per place key: automatic, or `manual` where the user chose. */
  choice: Record<string, number>;
  manual: Record<string, number>;
  /** Set once every place is found: the trips plus any connecting legs. */
  legs: PlannedLeg[] | null;
  routes: Lookup<Route>[];
  running: boolean;
}

type Step = { step: 'pick'; error?: string } | { step: 'reading'; fileName: string } | ({ step: 'review' } & Review);

/** Free geocoding and routing services: a couple of requests at a time is polite and fast enough. */
const GEOCODE_CONCURRENCY = 2;
const ROUTE_CONCURRENCY = 3;

function formatHours(seconds: number): string {
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}

const tripPlaces = (trip: TripRow) => [trip.from, trip.to].filter(Boolean);

export function ImportDialog() {
  const [state, setState] = useState<Step>({ step: 'pick' });
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const close = useCallback(() => {
    abortRef.current?.abort();
    uiActions.closeImport();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  /** Update the review in place, ignoring late results once the user has moved on. */
  const patchReview = (signal: AbortSignal, fn: (r: Review) => Partial<Review>) =>
    setState((s) => (s.step === 'review' && !signal.aborted ? { ...s, ...fn(s) } : s));

  /** Find every place, then route every leg. Results already found are kept (retry = run again). */
  const resolve = async (base: Review) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const { signal } = ctrl;

    const names = new Map<string, string>();
    for (const trip of base.trips) for (const text of tripPlaces(trip)) names.set(placeKey(text), text);
    const places = { ...base.places };
    const todo = [...names.keys()].filter((k) => places[k]?.state !== 'ok');
    for (const k of todo) places[k] = { state: 'pending' };
    patchReview(signal, () => ({ running: true, places: { ...places }, legs: null, routes: [] }));

    await runLimited(
      todo,
      GEOCODE_CONCURRENCY,
      async (key) => {
        try {
          places[key] = { state: 'ok', value: await geocodeCandidates(names.get(key)!, signal) };
        } catch (err) {
          if (signal.aborted) return;
          places[key] = { state: 'error', message: isAbortError(err) ? 'Search timed out.' : describeError(err) };
        }
        patchReview(signal, (r) => ({ places: { ...r.places, [key]: places[key]! } }));
      },
      signal,
    );
    if (signal.aborted) return;

    const candidates: Record<string, Place[]> = {};
    for (const [k, p] of Object.entries(places)) if (p.state === 'ok') candidates[k] = p.value;
    const choice = choosePlaces(base.trips, candidates, base.manual);
    const found = (text: string) => {
      const k = placeKey(text);
      return candidates[k]?.[choice[k] ?? 0] ?? null;
    };
    const blocked = base.trips.some((t) => t.errors.length > 0 || !found(t.from) || !found(t.to));
    patchReview(signal, () => ({ choice }));
    if (blocked) {
      patchReview(signal, () => ({ running: false }));
      return;
    }

    const legs = planLegs(
      base.trips,
      base.trips.map((t) => ({ origin: found(t.from)!, destination: found(t.to)! })),
    );
    const routes: Lookup<Route>[] = legs.map(() => ({ state: 'pending' }));
    patchReview(signal, () => ({ legs, routes: [...routes] }));

    await runLimited(
      legs,
      ROUTE_CONCURRENCY,
      async (leg, i) => {
        try {
          if (samePlace(leg.origin, leg.destination)) {
            throw new Error(`“${leg.origin.name}” and “${leg.destination.name}” are the same place. Be more specific.`);
          }
          routes[i] = { state: 'ok', value: await routeLeg(leg, signal) };
        } catch (err) {
          if (signal.aborted) return;
          routes[i] = { state: 'error', message: describeError(err) };
        }
        patchReview(signal, (r) => {
          const next = r.routes.slice();
          next[i] = routes[i]!;
          return { routes: next };
        });
      },
      signal,
    );
    patchReview(signal, () => ({ running: false }));
  };

  const openFile = async (file: File) => {
    abortRef.current?.abort();
    setState({ step: 'reading', fileName: file.name });
    try {
      const { readTemplate } = await import('../../import/template');
      const trips = await readTemplate(file);
      if (trips.length === 0) {
        setState({ step: 'pick', error: `No trips found in “${file.name}”. Fill in at least one row under the header.` });
        return;
      }
      const review: Review = {
        fileName: file.name,
        trips,
        places: {},
        choice: {},
        manual: {},
        legs: null,
        routes: [],
        running: true,
      };
      setState({ step: 'review', ...review });
      void resolve(review);
    } catch (err) {
      setState({ step: 'pick', error: describeError(err) });
    }
  };

  const downloadTemplate = async () => {
    try {
      const { buildTemplate } = await import('../../import/template');
      download(await buildTemplate(), 'vet-trips-template.xlsx');
    } catch (err) {
      setState({ step: 'pick', error: describeError(err) });
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) void openFile(file);
  };

  const review = state.step === 'review' ? state : null;
  const ready = !!review?.legs && review.routes.length > 0 && review.routes.every((r) => r.state === 'ok') && !review.running;

  const confirm = () => {
    if (!review?.legs || !ready) return;
    const routes = review.routes.map((r) => (r as { state: 'ok'; value: Route }).value);
    const first = review.legs[0]!.origin.name;
    const last = review.legs[review.legs.length - 1]!.destination.name;
    const journey = buildJourney(`${first} → ${last}`, review.legs, routes);
    journeyActions.load(journey);
    rememberLast(journey.id);
    saveProject(journey).catch((err) => console.error('[vet] could not save imported journey', err));
    uiActions.closeImport();
    uiActions.requestExport();
  };

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-title"
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      <div
        className="flex max-h-[86vh] w-[820px] max-w-[94vw] flex-col rounded-lg bg-panel shadow-2xl ring-1 ring-line-strong"
        data-testid="import-dialog"
      >
        <div className="flex items-center justify-between border-b border-line px-7 py-4">
          <h2 id="import-title" className="font-mono text-[11px] tracking-[0.28em] text-muted">
            IMPORT TRIPS FROM EXCEL
          </h2>
          <button type="button" aria-label="Close" className="text-faint hover:text-fg" onClick={close}>
            <CloseIcon size={14} />
          </button>
        </div>

        {state.step !== 'review' && (
          <div className="px-7 py-6">
            <ol className="space-y-1.5 text-[12.5px] leading-relaxed text-fg/85">
              <li>
                <span className="font-mono text-accent">1.</span> Download the template and fill in one row per trip: from, to,
                transport (pick from the list), and optionally month and times. Any number of rows.
              </li>
              <li>
                <span className="font-mono text-accent">2.</span> Upload it here. Vệt finds every place and route and shows you
                what it found.
              </li>
              <li>
                <span className="font-mono text-accent">3.</span> Confirm, and the video starts rendering.
              </li>
            </ol>

            <Button className="mt-5 h-9 px-4" onClick={downloadTemplate} data-testid="download-template">
              <DownloadIcon size={14} /> Download template (.xlsx)
            </Button>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              className={`mt-5 grid h-36 place-items-center rounded-lg border border-dashed text-center transition ${
                dragging ? 'border-accent bg-accent/5' : 'border-line-strong'
              }`}
            >
              {state.step === 'reading' ? (
                <span className="flex items-center gap-2 text-[12.5px] text-muted">
                  <SpinnerIcon size={13} /> Reading {state.fileName}…
                </span>
              ) : (
                <div>
                  <div className="text-[12.5px] text-muted">Drop the filled-in .xlsx here</div>
                  <Button variant="primary" className="mt-3 h-9 px-5 text-[11.5px]" onClick={() => fileRef.current?.click()}>
                    CHOOSE FILE
                  </Button>
                </div>
              )}
            </div>
            {state.step === 'pick' && state.error && <p className="mt-3 text-[12px] text-danger">{state.error}</p>}
          </div>
        )}

        {review && (
          <ReviewBody
            review={review}
            onPick={(key, index) => {
              const next: Review = { ...review, manual: { ...review.manual, [key]: index } };
              setState({ step: 'review', ...next });
              void resolve(next);
            }}
          />
        )}

        {review && (
          <div className="flex items-center justify-between gap-3 border-t border-line px-7 py-4">
            <Button variant="quiet" className="h-9 px-2" onClick={() => fileRef.current?.click()}>
              Choose another file
            </Button>
            <div className="flex items-center gap-2">
              {!review.running && !ready && hasRetryable(review) && (
                <Button className="h-9 px-4" onClick={() => void resolve(review)}>
                  Retry failed
                </Button>
              )}
              <Button variant="ghost" className="h-9 px-4" onClick={close}>
                Cancel
              </Button>
              <Button variant="primary" className="h-9 px-5 text-[11.5px]" disabled={!ready} onClick={confirm} data-testid="import-confirm">
                CONFIRM · CREATE VIDEO
              </Button>
            </div>
          </div>
        )}

        <input
          ref={fileRef}
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          className="hidden"
          data-testid="import-file"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void openFile(file);
          }}
        />
      </div>
    </div>
  );
}

/** Failures worth trying again: lookups and routes (not mistakes in the sheet itself). */
function hasRetryable(r: Review): boolean {
  return Object.values(r.places).some((p) => p.state === 'error') || r.routes.some((p) => p.state === 'error');
}

type PickHandler = (key: string, index: number) => void;

interface PlaceRef {
  key: string;
  text: string;
  lookup: Lookup<Place[]> | undefined;
  choice: number;
}

function ReviewBody({ review, onPick }: { review: Review; onPick: PickHandler }) {
  const { trips, places, legs, routes } = review;
  const placeOf = (text: string) => places[placeKey(text)];
  const refOf = (text: string): PlaceRef => ({
    key: placeKey(text),
    text,
    lookup: placeOf(text),
    choice: review.choice[placeKey(text)] ?? 0,
  });

  const sheetErrors = trips.filter((t) => t.errors.length > 0).length;
  const placeErrors = trips.filter((t) => tripPlaces(t).some((p) => placeOf(p)?.state === 'error')).length;
  const routeErrors = legs ? legs.filter((_, i) => routes[i]?.state === 'error').length : 0;
  const routed = legs ? routes.filter((r) => r.state === 'ok').length : 0;
  const connectors = legs?.filter((l) => l.kind === 'connector').length ?? 0;
  const totalDistance = routes.reduce((sum, r) => sum + (r.state === 'ok' ? r.value.distance : 0), 0);
  const problems = sheetErrors + placeErrors + routeErrors;

  let status: string;
  if (review.running && !legs) status = 'Finding places…';
  else if (review.running) status = `Routing ${routed} / ${legs!.length} legs…`;
  else if (problems > 0) status = `${problems} ${problems === 1 ? 'trip needs' : 'trips need'} attention`;
  else status = 'Everything found. Ready to create the video.';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-end justify-between gap-6 px-7 pb-4 pt-5">
        <div>
          <div className="flex items-baseline gap-2.5">
            <span className="text-[40px] font-semibold leading-none tabular-nums" data-testid="import-trip-count">
              {trips.length}
            </span>
            <span className="text-[13px] text-muted">{trips.length === 1 ? 'trip' : 'trips'}</span>
          </div>
          <div className="mt-2 truncate font-mono text-[10.5px] text-faint" title={review.fileName}>
            {review.fileName}
          </div>
        </div>
        <div className="text-right font-mono text-[11px] leading-relaxed text-muted">
          <div className={`flex items-center justify-end gap-1.5 ${problems > 0 && !review.running ? 'text-danger' : ''}`}>
            {review.running && <SpinnerIcon size={11} />} {status}
          </div>
          {legs && (
            <div>
              {legs.length} legs{connectors > 0 ? ` (incl. ${connectors} connecting)` : ''}
              {totalDistance > 0 && ` · ${formatDistance(totalDistance)}`}
            </div>
          )}
        </div>
      </div>

      <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto border-t border-line">
        <table className="w-full border-collapse text-[12px]">
          <thead className="sticky top-0 bg-panel">
            <tr className="font-mono text-[9.5px] tracking-[0.18em] text-faint">
              <th className="w-[76px] py-2 pl-7 text-left font-normal">ROW</th>
              <th className="py-2 text-left font-normal">TRIP</th>
              <th className="w-[150px] py-2 text-left font-normal">WHEN</th>
              <th className="w-[210px] py-2 pr-7 text-left font-normal">STATUS</th>
            </tr>
          </thead>
          <tbody>
            {trips.map((trip, i) => {
              const tripLegs = legs ? legs.map((leg, li) => ({ leg, route: routes[li] })).filter((x) => x.leg.trip === i) : [];
              const connector = tripLegs.find((x) => x.leg.kind === 'connector');
              const own = tripLegs.find((x) => x.leg.kind === 'trip');
              return (
                <TripRowView
                  key={trip.row}
                  trip={trip}
                  from={refOf(trip.from)}
                  to={refOf(trip.to)}
                  onPick={review.running && !legs ? undefined : onPick}
                  connector={connector}
                  own={own}
                />
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** The place a name was matched to; a dropdown to pick another match when there are several. */
function PlacePick({ place, onPick }: { place: PlaceRef; onPick?: PickHandler }) {
  const { text, lookup, choice } = place;
  if (!text) return <span className="text-danger">—</span>;
  if (lookup?.state !== 'ok') return <span className={lookup?.state === 'error' ? 'text-danger' : ''}>{text}</span>;
  const candidates = lookup.value;
  const chosen = candidates[choice] ?? candidates[0]!;
  if (candidates.length === 1 || !onPick) return <span title={chosen.displayName}>{chosen.name}</span>;
  return (
    <span className="relative inline-block max-w-[220px] align-bottom" title={`${chosen.displayName} — click to pick another match`}>
      <span className="block truncate border-b border-dashed border-line-strong">{chosen.name}</span>
      <select
        aria-label={`Which “${text}”?`}
        value={choice}
        onChange={(e) => onPick(place.key, Number(e.target.value))}
        className="absolute inset-0 cursor-pointer opacity-0"
      >
        {candidates.map((c, i) => (
          <option key={c.id + i} value={i}>
            {c.displayName}
          </option>
        ))}
      </select>
    </span>
  );
}

function TripRowView({
  trip,
  from,
  to,
  connector,
  own,
  onPick,
}: {
  trip: TripRow;
  from: PlaceRef;
  to: PlaceRef;
  onPick?: PickHandler;
  connector?: { leg: PlannedLeg; route: Lookup<Route> | undefined };
  own?: { leg: PlannedLeg; route: Lookup<Route> | undefined };
}) {
  const placeError = [from.lookup, to.lookup].find((p) => p?.state === 'error') as { message: string } | undefined;
  const searching = from.lookup?.state === 'pending' || to.lookup?.state === 'pending';
  const context = (ref: PlaceRef) => {
    const c = ref.lookup?.state === 'ok' ? ref.lookup.value[ref.choice] : undefined;
    return c ? c.displayName.split(', ').slice(1, 3).join(', ') : '';
  };
  // A small place picked among several same-named ones is the likeliest wrong guess: say so.
  const doubtful = [from, to].filter((ref) => {
    if (ref.lookup?.state !== 'ok' || ref.lookup.value.length < 2) return false;
    return (ref.lookup.value[ref.choice]?.importance ?? 1) < 0.3;
  });
  const when = [trip.date ? trip.date.split('-').reverse().join('/') : null, [trip.depart, trip.arrive].filter(Boolean).join('–') || null]
    .filter(Boolean)
    .join(' · ');

  return (
    <>
      {connector && (
        <tr className="text-faint">
          <td />
          <td className="py-1.5 text-[11px] italic" colSpan={2}>
            + connecting leg {connector.leg.origin.name} → {connector.leg.destination.name}
          </td>
          <td className="py-1.5 pr-7 font-mono text-[10.5px]">
            <RouteStatus leg={connector.leg} route={connector.route} />
          </td>
        </tr>
      )}
      <tr className="border-t border-line align-top" data-testid="import-row">
        <td className="py-2.5 pl-7 font-mono text-[11px] text-faint">{trip.row}</td>
        <td className="py-2.5 pr-3">
          <div className="flex items-center gap-2 text-fg/90">
            <TransportIcon mode={trip.transport} size={14} className="shrink-0 text-muted" />
            <span className="min-w-0">
              <PlacePick place={from} onPick={onPick} /> <span className="text-faint">→</span> <PlacePick place={to} onPick={onPick} />
            </span>
          </div>
          {(context(from) || context(to)) && (
            <div className="mt-0.5 truncate pl-[22px] text-[10.5px] text-faint">
              {context(from) || '—'} → {context(to) || '—'}
            </div>
          )}
          {trip.errors.map((e) => (
            <div key={e} className="mt-1 pl-[22px] text-[11px] text-danger">
              {e}
            </div>
          ))}
          {trip.warnings.map((w) => (
            <div key={w} className="mt-1 pl-[22px] text-[11px] text-accent/80">
              {w}
            </div>
          ))}
          {doubtful.map((ref) => (
            <div key={ref.key} className="mt-1 pl-[22px] text-[11px] text-accent/80" data-testid="import-doubtful">
              “{ref.text}” matched a small place — check it, or click the name to pick another match.
            </div>
          ))}
        </td>
        <td className="py-2.5 font-mono text-[11px] text-muted">{when || <span className="text-faint">—</span>}</td>
        <td className="py-2.5 pr-7 font-mono text-[10.5px]">
          {trip.errors.length > 0 ? (
            <span className="text-danger">Fix in the sheet</span>
          ) : placeError ? (
            <span className="text-danger">{placeError.message}</span>
          ) : searching ? (
            <span className="flex items-center gap-1.5 text-muted">
              <SpinnerIcon size={11} /> Finding places…
            </span>
          ) : own ? (
            <RouteStatus leg={own.leg} route={own.route} />
          ) : (
            <span className="text-faint">Waiting…</span>
          )}
        </td>
      </tr>
    </>
  );
}

function RouteStatus({ leg, route }: { leg: PlannedLeg; route: Lookup<Route> | undefined }) {
  if (!route || route.state === 'pending') {
    return (
      <span className="flex items-center gap-1.5 text-muted">
        <SpinnerIcon size={11} /> Routing…
      </span>
    );
  }
  if (route.state === 'error') return <span className="text-danger">{route.message}</span>;
  return (
    <span className="text-muted" data-testid="import-route">
      <span className="text-accent">✓</span> {TRANSPORT[leg.transport].label.toUpperCase()} · {formatDistance(route.value.distance)} ·{' '}
      {formatHours(route.value.estimatedDuration)}
    </span>
  );
}
