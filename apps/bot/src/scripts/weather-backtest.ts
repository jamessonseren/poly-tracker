/**
 * Weather backtest, step 1: do Polymarket's daily temperature ladders hold an
 * edge a bot could take, before any bot is built for one?
 *
 * Copying weather wallets lost: W-6000 (bilberry) −3.4% on 942 copies
 * 10-19..11-12, and the ≥30¢ entry floor that fitted its first week (+9.2%)
 * lost 1.8% on the weeks after. The best weather wallets make markets and trade
 * out, which a buy-and-hold copy cannot follow. So this tests strategies that
 * follow no wallet:
 *
 *   D-1  forecast, decided at --decide-hour local the day before
 *   D0   forecast, decided at --decide-hour local on the day, given the
 *        reports published by then (the high so far bounds the high)
 *   OBS  dead buckets: once a published routine METAR has put the day's high
 *        above a bucket (the low below one), it cannot win - buy its NO right
 *        after that report, at --obs-max-price at most.
 *
 * Forecast model: the mean over --models of each model's hourly forecast's
 * daily max / min, corrected by that station's mean error over its last 21
 * settled days, with a normal spread of that station's error, shrunk toward the
 * pooled spread while its sample is small. Walk-forward: a day is priced only
 * from days settled before its decision moment, and not before a station has
 * --warmup of them. Each bucket's probability comes from the rules' own
 * conversion and rounding (weather.ts).
 *
 * Each decision uses the run a live bot would have had: the newest --run-hours
 * (UTC) run published by the decision moment, taken as --publish-delay-h after
 * its start (ECMWF's open data is complete ~8 h after). Read from Open-Meteo's
 * single-runs archive. A first version used `previous_dayN` series instead,
 * which on the day priced with runs about a day old against a market that had
 * the night's runs and reports: it lost 86% on NYC + London, mostly on 1c
 * tickets, which said more about the stale runs than about the market.
 *
 * Forecast entries are taken between --price-range only: the normal's tails
 * decide nothing there. A 1% floor on the model's probability, tried first,
 * read a 0.1c ticket as +900% EV and bought dozens that all lost.
 *
 * Prices are measured, never assumed (CLAUDE.md, fees and simulation): an entry
 * fills at the first taker trade that bought the same side, or sold the other,
 * at least --latency s after the decision moment and within --fill-window s,
 * and pays the market's taker fee out of the shares as a paper fill does. No
 * such trade, no entry (counted). $1 a trade, held to settlement, settled by the
 * market's own result.
 *
 * Usage (from apps/bot):
 *   npx tsx src/scripts/weather-backtest.ts [--days=28] [--cities=nyc,london]
 *     [--kind=high|low|both] [--latency=3] [--fill-window=7200] [--decide-hour=8]
 *     [--min-ev=0.1] [--price-range=0.03,0.97] [--warmup=7] [--obs-max-price=0.995]
 *     [--models=ecmwf_ifs025,gfs_seamless,icon_seamless] [--run-hours=0,12]
 *     [--publish-delay-h=8] [--out=weather-backtest.json]
 *
 * Sources, all public and keyless: Gamma (ladders), the Data API (taker trades
 * by event), aviationweather.gov (the METARs the markets settle on; it keeps 30
 * days, hence --days ≤ 28) and Open-Meteo (single runs). Every read about
 * the past is cached under .analyze-cache/weather, so a re-run with other
 * thresholds makes no requests.
 */
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { v2Walk, type V2Trade } from '../dataapi.js';
import { writeFileAtomic } from '../fs-atomic.js';
import { isFinal } from '../history-cache.js';
import { takerFee } from '../polymarket.js';
import {
  addDays,
  bucketHolds,
  bucketProbabilityGiven,
  isRoutineMetar,
  localDate,
  localHour,
  localToUtcMs,
  metarTemperature,
  parseBucket,
  qualifyingValue,
  type BucketRange,
  type TempUnit,
} from '../weather.js';

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
function num(name: string, def: number): number {
  const raw = flag(name);
  const n = raw === undefined ? def : Number(raw);
  if (!Number.isFinite(n)) throw new Error(`--${name}=${raw}: not a number`);
  return n;
}
const list = (name: string, def: string): string[] =>
  (flag(name) ?? def)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const DAYS = num('days', 28);
if (DAYS < 1 || DAYS > 28) throw new Error('--days: 1..28 (aviationweather.gov keeps 30 days of METARs)');
const CITIES = flag('cities') ? new Set(list('cities', '').map((c) => c.toLowerCase())) : null;
const KIND = flag('kind') ?? 'both';
if (!['high', 'low', 'both'].includes(KIND)) throw new Error('--kind: high, low or both');
const LATENCY_S = num('latency', 3);
const FILL_WINDOW_S = num('fill-window', 7200);
const DECIDE_HOUR = num('decide-hour', 8);
const MIN_EV = num('min-ev', 0.1);
const EV_GRID = [...new Set([0, 0.05, 0.1, 0.2, 0.3, 0.5, MIN_EV])].sort((a, b) => a - b);
const MIN_TRAIN = num('warmup', 7);
const OBS_MAX_PRICE = num('obs-max-price', 0.995);
const MODELS = list('models', 'ecmwf_ifs025,gfs_seamless,icon_seamless');
const RUN_HOURS = list('run-hours', '0,12')
  .map(Number)
  .sort((a, b) => b - a);
const PUBLISH_DELAY_MS = num('publish-delay-h', 8) * 3_600_000;
const [PRICE_MIN, PRICE_MAX] = list('price-range', '0.03,0.97').map(Number) as [number, number];
const CACHE_DIR = flag('cache') ?? join(process.cwd(), '.analyze-cache', 'weather');
const OUT = flag('out') ?? join(process.cwd(), 'weather-backtest.json');

/** Settled days a station's error is measured over. */
const TRAIN_DAYS = 21;
/** Pseudo-days of the pooled spread mixed into a station's own (shrinkage). */
const SHRINK = 5;
const SIGMA_FLOOR_C = 0.5;
/** A forecast day needs most of its hours. */
const MIN_FORECAST_HOURS = 20;
/** A day's observations are complete with this many routine reports (US hourly 24, elsewhere half-hourly 48). */
const MIN_ROUTINE_OBS = 18;
/** How far back the last trade still counts as the market's price for the Brier comparison. */
const MARKET_PRICE_MAX_AGE_S = 6 * 3600;

const GAMMA_API = 'https://gamma-api.polymarket.com';
/** Observation dates per Gamma listing: 5 (+1 margin each side) × ~85 ladders stays far under its offset cap. */
const LIST_DATES_PER_CALL = 5;
const AWC_API = 'https://aviationweather.gov/api/data';
const OPEN_METEO_RUNS = 'https://single-runs-api.open-meteo.com/v1/forecast';
const OPEN_METEO = 'https://api.open-meteo.com/v1/forecast';
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const METAR_CHUNK_MS = 72 * HOUR_MS;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** GET JSON with backoff on 429 / 5xx / network errors; any other 4xx is a request bug and throws at once. */
async function getJson<T>(url: string, attempts = 8): Promise<T> {
  let last: unknown;
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(url, {
        headers: { accept: 'application/json', 'user-agent': 'poly-bot/weather-backtest' },
        signal: AbortSignal.timeout(30_000),
      });
      if (res.ok) return (await res.json()) as T;
      if (res.status !== 429 && res.status < 500) {
        throw Object.assign(new Error(`${res.status} ${(await res.text().catch(() => '')).slice(0, 160)} ${url.slice(0, 160)}`), { fatal: true });
      }
      last = new Error(`${res.status} ${url.slice(0, 160)}`);
    } catch (err) {
      if ((err as { fatal?: boolean }).fatal) throw err;
      last = err;
    }
    if (i < attempts) await sleep(Math.min(20_000, 500 * 2 ** (i - 1)) + Math.random() * 250);
  }
  throw last instanceof Error ? last : new Error(`request failed: ${url}`);
}

async function pool<T, R>(items: T[], width: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i] as T, i);
      }
    }),
  );
  return out;
}

// ── cache ───────────────────────────────────────────────────────────────────
//
// Only reads about a moment that is over are kept (`isFinal`): a METAR chunk
// still open, or a ladder not yet settled, is read again next run.

function cacheFile(key: string): string {
  return join(CACHE_DIR, `${key.replace(/[^A-Za-z0-9._+-]/g, '_')}.json`);
}

function cacheRead<T>(key: string, momentMs = 0): T | null {
  const file = cacheFile(key);
  if (!existsSync(file)) return null;
  try {
    if (momentMs && !isFinal(statSync(file).mtimeMs, momentMs)) return null;
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

function cacheWrite(key: string, value: unknown, momentMs = 0): void {
  if (momentMs && !isFinal(Date.now(), momentMs)) return;
  if (!existsSync(CACHE_DIR)) mkdirSync(CACHE_DIR, { recursive: true });
  writeFileAtomic(cacheFile(key), JSON.stringify(value));
}

// ── ladders ─────────────────────────────────────────────────────────────────

interface GammaMarketRow {
  conditionId?: string;
  groupItemTitle?: string;
  outcomes?: string;
  outcomePrices?: string;
  clobTokenIds?: string;
  closed?: boolean;
  umaResolutionStatus?: string;
  feesEnabled?: boolean;
  feeSchedule?: { rate?: number } | null;
}

interface GammaEventRow {
  id: string;
  slug: string;
  eventDate?: string;
  resolutionSource?: string;
  description?: string;
  markets?: GammaMarketRow[];
}

/** A bucket as cached: its range is re-read from the title, since JSON has no Infinity. */
interface CachedBucket {
  title: string;
  conditionId: string;
  yes: string;
  no: string;
  won: boolean;
  fee: number;
}

interface CachedLadder {
  id: string;
  slug: string;
  city: string;
  kind: 'high' | 'low';
  date: string;
  station: string;
  buckets: CachedBucket[];
}

type Bucket = CachedBucket & BucketRange;

interface Ladder extends Omit<CachedLadder, 'buckets'> {
  unit: TempUnit;
  buckets: Bucket[];
}

const SLUG_RE = /^(highest|lowest)-temperature-in-(.+)-on-([a-z]+)-(\d{1,2})-(\d{4})$/;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** A settled ladder from its Gamma event, or why it is skipped. */
function toLadder(e: GammaEventRow): CachedLadder | string {
  const s = SLUG_RE.exec(e.slug);
  if (!s) return 'slug not a temperature ladder';
  const month = MONTHS.indexOf(s[3]!);
  const date =
    e.eventDate && /^\d{4}-\d{2}-\d{2}$/.test(e.eventDate)
      ? e.eventDate
      : month >= 0
        ? `${s[5]}-${String(month + 1).padStart(2, '0')}-${s[4]!.padStart(2, '0')}`
        : '';
  if (!date) return 'no observation date';
  // Hong Kong settles on the Observatory's "Absolute Daily Max", not a METAR;
  // and until about 2026-10-25 every ladder settled on NOAA's station time
  // series (weather.gov/wrh/timeseries), whose rounding this does not model.
  if (!/METAR/.test(e.description ?? '')) return 'not settled on METARs (NOAA rules before ~10-25, Hong Kong Observatory)';
  const station = /ids=([A-Z0-9]{4})\b/.exec(e.resolutionSource ?? '')?.[1] ?? /\(([A-Z]{4})\)/.exec(e.description ?? '')?.[1];
  if (!station) return 'no station';
  const buckets: CachedBucket[] = [];
  for (const m of e.markets ?? []) {
    if (!m.closed || (m.umaResolutionStatus && m.umaResolutionStatus !== 'resolved')) return 'not settled';
    try {
      const outcomes = JSON.parse(m.outcomes ?? '[]') as string[];
      const prices = JSON.parse(m.outcomePrices ?? '[]') as string[];
      const tokens = JSON.parse(m.clobTokenIds ?? '[]') as string[];
      const y = outcomes.indexOf('Yes');
      const n = outcomes.indexOf('No');
      if (y < 0 || n < 0 || !tokens[y] || !tokens[n] || !m.conditionId) return 'market shape';
      if (!parseBucket(m.groupItemTitle ?? '')) return 'bucket title unread';
      buckets.push({
        title: m.groupItemTitle!,
        conditionId: m.conditionId,
        yes: tokens[y]!,
        no: tokens[n]!,
        won: Number(prices[y]) === 1,
        fee: m.feesEnabled === false ? 0 : Number(m.feeSchedule?.rate ?? 0.05),
      });
    } catch {
      return 'market shape';
    }
  }
  if (buckets.length < 2) return 'too few buckets';
  if (buckets.filter((b) => b.won).length !== 1) return 'not exactly one winner';
  return { id: String(e.id), slug: e.slug, city: s[2]!, kind: s[1] === 'highest' ? 'high' : 'low', date, station, buckets };
}

function revive(c: CachedLadder): Ladder | null {
  const buckets: Bucket[] = [];
  for (const b of c.buckets) {
    const r = parseBucket(b.title);
    if (!r) return null;
    buckets.push({ ...b, ...r });
  }
  const unit = buckets[0]!.unit;
  if (buckets.some((b) => b.unit !== unit)) return null;
  buckets.sort((a, b) => a.lo - b.lo);
  return { ...c, unit, buckets };
}

/** Every settled ladder observed on `dates`, cached per date once its markets are long settled. */
async function loadLadders(dates: string[]): Promise<{ ladders: Ladder[]; skipped: Record<string, number> }> {
  const skipped: Record<string, number> = {};
  const byDate = new Map<string, { ladders: CachedLadder[]; skipped: Record<string, number> }>();
  const missing: string[] = [];
  for (const d of dates) {
    // Settled by 11:59 PM ET the next day at the latest; a day later it is final.
    const hit = cacheRead<{ ladders: CachedLadder[]; skipped: Record<string, number> }>(`ladders-${d}`, Date.parse(`${addDays(d, 3)}T00:00:00Z`));
    if (hit) byDate.set(d, hit);
    else missing.push(d);
  }
  if (missing.length) {
    const fresh = new Map<string, { ladders: CachedLadder[]; skipped: Record<string, number> }>(missing.map((d) => [d, { ladders: [], skipped: {} }]));
    const LIMIT = 50;
    let read = 0;
    // Gamma refuses an offset past ~2,000 (422, "offset too large"): 28 days of
    // ~85 ladders a day hit it on the first full run, so the dates are listed a
    // few at a time.
    for (let c = 0; c < missing.length; c += LIST_DATES_PER_CALL) {
      const chunk = new Set(missing.slice(c, c + LIST_DATES_PER_CALL));
      const from = missing[c]!;
      const to = missing[Math.min(c + LIST_DATES_PER_CALL, missing.length) - 1]!;
      for (let offset = 0; ; offset += LIMIT) {
        const qs = new URLSearchParams({
          tag_slug: 'daily-temperature',
          closed: 'true',
          // endDate is noon UTC of the observation date; a day either side for safety.
          end_date_min: `${addDays(from, -1)}T00:00:00Z`,
          end_date_max: `${addDays(to, 1)}T23:59:59Z`,
          order: 'id',
          ascending: 'true',
          limit: String(LIMIT),
          offset: String(offset),
        });
        const page = await getJson<GammaEventRow[]>(`${GAMMA_API}/events?${qs.toString()}`);
        for (const e of page) {
          const l = toLadder(e);
          const date = typeof l === 'string' ? (e.eventDate ?? '') : l.date;
          // Windows overlap by the day of margin: each date is taken from its own window only.
          const slot = chunk.has(date) ? fresh.get(date) : undefined;
          if (!slot) continue;
          if (typeof l === 'string') slot.skipped[l] = (slot.skipped[l] ?? 0) + 1;
          else slot.ladders.push(l);
        }
        read += page.length;
        process.stdout.write(`\r  ladders: ${read} events read`);
        if (page.length < LIMIT) break;
      }
    }
    process.stdout.write('\n');
    for (const [d, v] of fresh) {
      cacheWrite(`ladders-${d}`, v, Date.parse(`${addDays(d, 3)}T00:00:00Z`));
      byDate.set(d, v);
    }
  }
  const ladders: Ladder[] = [];
  for (const d of dates) {
    const v = byDate.get(d);
    if (!v) continue;
    for (const [k, n] of Object.entries(v.skipped)) skipped[k] = (skipped[k] ?? 0) + n;
    for (const c of v.ladders) {
      if (CITIES && !CITIES.has(c.city)) continue;
      if (KIND !== 'both' && c.kind !== KIND) continue;
      const l = revive(c);
      if (l) ladders.push(l);
      else skipped['bucket title unread'] = (skipped['bucket title unread'] ?? 0) + 1;
    }
  }
  return { ladders, skipped };
}

// ── stations, forecasts, observations ──────────────────────────────────────

interface Station {
  icao: string;
  lat: number;
  lon: number;
  /** IANA zone, from Open-Meteo: the rules count a report by the station's local date. */
  tz: string;
}

async function stationInfo(icaos: string[]): Promise<Map<string, Station>> {
  const cached = cacheRead<Record<string, Station>>('stations') ?? {};
  const need = icaos.filter((i) => !cached[i]?.tz);
  for (let i = 0; i < need.length; i += 40) {
    const rows = await getJson<Array<{ icaoId: string; lat: number; lon: number }>>(
      `${AWC_API}/stationinfo?ids=${need.slice(i, i + 40).join(',')}&format=json`,
    );
    for (const r of rows) if (Number.isFinite(r.lat) && Number.isFinite(r.lon)) cached[r.icaoId] = { icao: r.icaoId, lat: r.lat, lon: r.lon, tz: '' };
  }
  await pool(
    need.filter((i) => cached[i] && !cached[i]!.tz),
    2,
    async (icao) => {
      const s = cached[icao]!;
      const res = await getJson<{ timezone?: string }>(`${OPEN_METEO}?latitude=${s.lat}&longitude=${s.lon}&timezone=auto&forecast_days=1&daily=temperature_2m_max`);
      if (res.timezone) s.tz = res.timezone;
    },
  );
  if (need.length) cacheWrite('stations', cached);
  return new Map(Object.entries(cached).filter(([, s]) => s.tz));
}

/** The newest run (started at one of --run-hours UTC) published by `atMs`. */
function runFor(atMs: number): number {
  const latest = atMs - PUBLISH_DELAY_MS;
  for (let day = Math.floor(latest / DAY_MS) * DAY_MS; ; day -= DAY_MS) {
    for (const h of RUN_HOURS) if (day + h * HOUR_MS <= latest) return day + h * HOUR_MS;
  }
}

/** One run's forecast daily extremes in °C, by the station's local date; the mean over the models that have the day. */
type RunForecast = Map<string, { max: number; min: number }>;

interface OpenMeteoRun {
  hourly?: Record<string, Array<number | null> | string[]>;
}

async function runForecast(st: Station, initMs: number): Promise<RunForecast> {
  const run = new Date(initMs).toISOString().slice(0, 16);
  const key = `omrun-${st.icao}-${run}-${MODELS.join('+')}`;
  let res = cacheRead<OpenMeteoRun>(key);
  if (!res) {
    const qs = new URLSearchParams({
      latitude: String(st.lat),
      longitude: String(st.lon),
      hourly: 'temperature_2m',
      models: MODELS.join(','),
      run,
      forecast_days: '4',
      timezone: 'GMT',
    });
    res = await getJson<OpenMeteoRun>(`${OPEN_METEO_RUNS}?${qs.toString()}`);
    // A past run never changes.
    cacheWrite(key, res);
  }
  const hourly = res.hourly ?? {};
  const dates = ((hourly.time ?? []) as string[]).map((t) => localDate(Date.parse(`${t}:00Z`), st.tz));
  const perDate = new Map<string, { max: number[]; min: number[] }>();
  for (const model of MODELS) {
    const series = (hourly[`temperature_2m_${model}`] ?? (MODELS.length === 1 ? hourly.temperature_2m : undefined)) as Array<number | null> | undefined;
    if (!series) continue;
    const days = new Map<string, number[]>();
    series.forEach((v, i) => {
      if (typeof v !== 'number') return;
      const d = dates[i]!;
      const vs = days.get(d) ?? [];
      vs.push(v);
      days.set(d, vs);
    });
    for (const [d, vs] of days) {
      if (vs.length < MIN_FORECAST_HOURS) continue;
      const slot = perDate.get(d) ?? { max: [], min: [] };
      slot.max.push(Math.max(...vs));
      slot.min.push(Math.min(...vs));
      perDate.set(d, slot);
    }
  }
  return new Map([...perDate.entries()].map(([d, v]) => [d, { max: mean(v.max), min: mean(v.min) }]));
}

interface Obs {
  obsMs: number;
  /** When aviationweather.gov had it: the earliest anyone could trade on it. */
  receiptMs: number;
  /** Local observation date: the day it counts toward. */
  date: string;
  c: number;
}

interface AwcMetar {
  obsTime: number;
  receiptTime?: string;
  metarType?: string;
  rawOb: string;
}

/** A station's routine reports carrying a temperature, from `fromMs` to now. */
async function observations(icao: string, tz: string, fromMs: number): Promise<Obs[]> {
  const now = Date.now();
  const nowHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const seen = new Set<string>();
  const out: Obs[] = [];
  // Chunks on a fixed 72 h grid, so a past chunk is the same request (and cache key) every run.
  const ends: number[] = [];
  for (let end = Math.ceil(now / METAR_CHUNK_MS) * METAR_CHUNK_MS; end > fromMs; end -= METAR_CHUNK_MS) ends.push(end);
  const chunks = await pool(ends, 1, async (end) => {
    const key = `metar-${icao}-${end}`;
    // A report can be corrected until the next day's first one; six hours on, a chunk is final.
    const hit = cacheRead<AwcMetar[]>(key, end + 6 * HOUR_MS);
    if (hit) return hit;
    const to = Math.min(end, nowHour);
    const hours = Math.round((to - (end - METAR_CHUNK_MS)) / HOUR_MS);
    if (hours <= 0) return [];
    const date = new Date(to).toISOString().replace(/\.\d{3}Z$/, 'Z');
    let rows: AwcMetar[];
    try {
      rows = await getJson<AwcMetar[]>(`${AWC_API}/metar?ids=${icao}&format=json&date=${date}&hours=${hours}`);
    } catch (err) {
      // Past the archive's 30 days AWC answers 400: that chunk is simply not there.
      if (String(err).includes('30 days')) return [];
      throw err;
    }
    await sleep(250); // aviationweather.gov asks for under 100 requests a minute
    const slim = (Array.isArray(rows) ? rows : []).map((r) => ({ obsTime: r.obsTime, receiptTime: r.receiptTime, metarType: r.metarType, rawOb: r.rawOb }));
    cacheWrite(key, slim, end + 6 * HOUR_MS);
    return slim;
  });
  for (const r of chunks.flat()) {
    if (!r?.rawOb || !isRoutineMetar(r.rawOb, r.metarType)) continue;
    const id = `${r.obsTime}|${r.rawOb}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const t = metarTemperature(r.rawOb);
    if (!t) continue;
    const obsMs = r.obsTime * 1000;
    const receipt = r.receiptTime ? Date.parse(r.receiptTime) : NaN;
    out.push({ obsMs, receiptMs: Number.isFinite(receipt) ? receipt : obsMs + 10 * 60_000, date: localDate(obsMs, tz), c: t.celsius });
  }
  return out.sort((a, b) => a.receiptMs - b.receiptMs);
}

/** Each local date's observed extremes, when the day's reports are complete. */
function dailyTruth(obs: Obs[]): Map<string, { max: number; min: number; n: number }> {
  const out = new Map<string, { max: number; min: number; n: number }>();
  for (const o of obs) {
    const d = o.date;
    const t = out.get(d) ?? { max: -Infinity, min: Infinity, n: 0 };
    t.max = Math.max(t.max, o.c);
    t.min = Math.min(t.min, o.c);
    t.n++;
    out.set(d, t);
  }
  for (const [d, t] of out) if (t.n < MIN_ROUTINE_OBS) out.delete(d);
  return out;
}

// ── trades and fills ───────────────────────────────────────────────────────

interface Tape {
  /** Token id. */
  a: string;
  s: 'BUY' | 'SELL';
  p: number;
  t: number;
}

/** Every taker trade on a ladder, oldest first; null when the history ran past the page cap. */
async function eventTape(l: Ladder): Promise<Tape[] | null> {
  const key = `trades-${l.id}`;
  const final = Date.parse(`${addDays(l.date, 3)}T00:00:00Z`);
  const hit = cacheRead<Tape[]>(key, final);
  if (hit) return hit;
  const walk = await v2Walk<V2Trade, Tape>((url) => getJson(url), 'trades', { event_id: l.id, taker_only: true, limit: 1000 }, {
    maxPages: 100,
    map: (r) => ({ a: r.token_id, s: r.side, p: Number(r.price), t: r.timestamp }),
  });
  if (!walk.exhausted) return null;
  const tape = walk.rows.sort((x, y) => x.t - y.t);
  cacheWrite(key, tape, final);
  return tape;
}

type Side = 'YES' | 'NO';

/** The first price a taker paid for `side` of a bucket in [fromS, fromS + window]: a buy of it, or a sell of the other side (the mirrored book). */
function firstFill(tape: Tape[], b: Bucket, side: Side, fromS: number): { p: number; t: number } | null {
  const own = side === 'YES' ? b.yes : b.no;
  const other = side === 'YES' ? b.no : b.yes;
  for (const r of tape) {
    if (r.t < fromS) continue;
    if (r.t > fromS + FILL_WINDOW_S) break;
    const p = r.a === own && r.s === 'BUY' ? r.p : r.a === other && r.s === 'SELL' ? 1 - r.p : null;
    if (p !== null && p > 0 && p < 1) return { p, t: r.t };
  }
  return null;
}

/** The YES price of the last trade on a bucket at or before `atS`, when recent enough. */
function marketYes(tape: Tape[], b: Bucket, atS: number): number | null {
  let last: number | null = null;
  for (const r of tape) {
    if (r.t > atS) break;
    if (r.t < atS - MARKET_PRICE_MAX_AGE_S) continue;
    if (r.a === b.yes) last = r.p;
    else if (r.a === b.no) last = 1 - r.p;
  }
  return last;
}

/** Shares a $1 taker buy at `p` keeps once the fee is paid out of them, as paper fills pay it. */
function netShares(p: number, rate: number): number {
  const shares = 1 / p;
  return shares - takerFee(shares, p, rate) / p;
}

// ── results ─────────────────────────────────────────────────────────────────

/** The forecast decisions: the day before, and on the day, at --decide-hour local. */
const DECISIONS = [
  { strategy: 'D-1', dayOffset: -1 },
  { strategy: 'D0', dayOffset: 0 },
] as const;
type Decision = (typeof DECISIONS)[number]['strategy'];
type Strategy = Decision | 'OBS';

interface Trade {
  strategy: Strategy;
  ladder: string;
  slug: string;
  city: string;
  kind: 'high' | 'low';
  date: string;
  bucket: string;
  side: Side;
  price: number;
  /** The model's probability for the side bought (1 for a dead bucket). */
  q: number;
  ev: number;
  fee: number;
  won: boolean;
  pnl: number;
  at: string;
  /** OBS: the local hour of the report that killed the bucket. */
  hour?: number;
  /** OBS: seconds from that report's publication to the fill. */
  lagS?: number;
}

function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

function sd(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
}

interface Summary {
  trades: number;
  ladders: number;
  winRate: number;
  avgPrice: number;
  pnl: number;
  roi: number;
  ci: [number, number];
  perDay: number;
  monthly: number;
}

/**
 * ROI with a 95% range from resampling whole ladders, not trades: a ladder's
 * buckets settle together (one wins, the rest lose), so trade-level resampling
 * would treat ten bets on one day's high as ten independent ones.
 */
function summarize(ts: Trade[], activeDays: number): Summary {
  const pnl = ts.reduce((a, t) => a + t.pnl, 0);
  const groups = new Map<string, { pnl: number; n: number }>();
  for (const t of ts) {
    const g = groups.get(t.ladder) ?? { pnl: 0, n: 0 };
    g.pnl += t.pnl;
    g.n++;
    groups.set(t.ladder, g);
  }
  const gs = [...groups.values()];
  const rois: number[] = [];
  if (gs.length >= 2) {
    for (let i = 0; i < 2000; i++) {
      let p = 0;
      let n = 0;
      for (let k = 0; k < gs.length; k++) {
        const g = gs[(Math.random() * gs.length) | 0]!;
        p += g.pnl;
        n += g.n;
      }
      rois.push(p / n);
    }
    rois.sort((a, b) => a - b);
  }
  const days = Math.max(1, activeDays);
  return {
    trades: ts.length,
    ladders: gs.length,
    winRate: ts.length ? ts.filter((t) => t.won).length / ts.length : 0,
    avgPrice: mean(ts.map((t) => t.price)),
    pnl,
    roi: ts.length ? pnl / ts.length : 0,
    ci: rois.length ? [rois[50]!, rois[1949]!] : [0, 0],
    perDay: ts.length / days,
    monthly: (pnl / days) * 30,
  };
}

const pct = (x: number): string => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
const usd = (x: number): string => `${x >= 0 ? '+' : '-'}$${Math.abs(x).toFixed(2)}`;

function row(label: string, s: Summary): string {
  return [
    label.padEnd(14),
    String(s.trades).padStart(6),
    String(s.ladders).padStart(7),
    s.perDay.toFixed(1).padStart(6),
    pct(s.winRate).replace('+', '').padStart(7),
    s.avgPrice.toFixed(2).padStart(6),
    pct(s.roi).padStart(7),
    `${pct(s.ci[0])}..${pct(s.ci[1])}`.padStart(17),
    usd(s.pnl).padStart(9),
    usd(s.monthly).padStart(9),
  ].join(' ');
}

const HEADER = `${'  '.padEnd(14)} ${'trades'.padStart(6)} ${'ladders'.padStart(7)} ${'/day'.padStart(6)} ${'wins'.padStart(7)} ${'price'.padStart(6)} ${'ROI'.padStart(7)} ${'95% (by ladder)'.padStart(17)} ${'P&L'.padStart(9)} ${'$/30d@$1'.padStart(9)}`;

function band(p: number): string {
  return p < 0.1 ? 'a <10c' : p < 0.3 ? 'b 10-30c' : p < 0.5 ? 'c 30-50c' : p < 0.7 ? 'd 50-70c' : p < 0.9 ? 'e 70-90c' : p < 0.97 ? 'f 90-97c' : 'g 97c+';
}

function groupBy<K extends string | number>(ts: Trade[], key: (t: Trade) => K): Map<K, Trade[]> {
  const m = new Map<K, Trade[]>();
  for (const t of ts) m.set(key(t), [...(m.get(key(t)) ?? []), t]);
  return new Map([...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
}

// ── main ────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const today = new Date().toISOString().slice(0, 10);
  const last = addDays(today, -2);
  const first = addDays(last, -(DAYS - 1));
  const dates = Array.from({ length: DAYS }, (_, i) => addDays(first, i));
  console.log(`Weather backtest ${first} .. ${last}${CITIES ? ` · cities ${[...CITIES].join(',')}` : ''}${KIND !== 'both' ? ` · ${KIND}s only` : ''}`);

  const { ladders, skipped } = await loadLadders(dates);
  if (!ladders.length) {
    console.log('No settled ladders in the window.');
    return;
  }
  const icaos = [...new Set(ladders.map((l) => l.station))].sort();
  console.log(`  ${ladders.length} ladders, ${new Set(ladders.map((l) => l.city)).size} cities, ${icaos.length} stations`);

  const info = await stationInfo(icaos);
  const stations = new Map<string, Station & { fc: Record<Decision, RunForecast>; obs: Obs[]; truth: ReturnType<typeof dailyTruth> }>();
  let done = 0;
  await pool(icaos, 2, async (icao) => {
    const s = info.get(icao);
    if (!s) return;
    try {
      // The run each decision would have had; one read per run (D0 of a day and D-1 of the next share one).
      const want = new Map<number, Array<{ strategy: Decision; date: string }>>();
      for (const d of dates) {
        for (const k of DECISIONS) {
          const init = runFor(localToUtcMs(addDays(d, k.dayOffset), DECIDE_HOUR, s.tz));
          want.set(init, [...(want.get(init) ?? []), { strategy: k.strategy, date: d }]);
        }
      }
      const fc: Record<Decision, RunForecast> = { 'D-1': new Map(), D0: new Map() };
      for (const [init, uses] of want) {
        const run = await runForecast(s, init);
        for (const u of uses) {
          const f = run.get(u.date);
          if (f) fc[u.strategy].set(u.date, f);
        }
      }
      const obs = await observations(icao, s.tz, Date.parse(`${addDays(first, -1)}T00:00:00Z`));
      stations.set(icao, { ...s, fc, obs, truth: dailyTruth(obs) });
    } catch (err) {
      console.log(`\n  ${icao}: ${err instanceof Error ? err.message : String(err)}`);
    }
    process.stdout.write(`\r  stations: ${++done}/${icaos.length} (forecasts + METARs)`);
  });
  process.stdout.write('\n');

  // ── settlement check: does our reading of the rules pick the market's winner?
  let checked = 0;
  let agreed = 0;
  const mismatches: string[] = [];
  for (const l of ladders) {
    const st = stations.get(l.station);
    const t = st?.truth.get(l.date);
    if (!t) continue;
    const v = qualifyingValue(l.kind === 'high' ? t.max : t.min, l.unit);
    const ours = l.buckets.find((b) => bucketHolds(b, v));
    checked++;
    if (ours?.won) agreed++;
    else mismatches.push(`${l.slug}: METAR ${v}°${l.unit} → ${ours?.title ?? 'no bucket'}, market → ${l.buckets.find((b) => b.won)?.title}`);
  }

  // ── forecast errors (°C) per station, decision and kind, for the walk-forward model
  interface Err {
    date: string;
    err: number;
  }
  const errs = new Map<string, Err[]>();
  const errKey = (icao: string, strategy: Decision, kind: string): string => `${icao}|${strategy}|${kind}`;
  for (const st of stations.values()) {
    for (const [d, t] of st.truth) {
      for (const { strategy } of DECISIONS) {
        const f = st.fc[strategy].get(d);
        if (!f) continue;
        for (const kind of ['high', 'low'] as const) {
          const k = errKey(st.icao, strategy, kind);
          errs.set(k, [...(errs.get(k) ?? []), { date: d, err: kind === 'high' ? t.max - f.max : t.min - f.min }]);
        }
      }
    }
  }
  for (const v of errs.values()) v.sort((a, b) => (a.date < b.date ? -1 : 1));
  const allErrs = (strategy: Decision, kind: string, through: string): number[] =>
    [...errs.entries()].filter(([k]) => k.endsWith(`|${strategy}|${kind}`)).flatMap(([, v]) => v.filter((e) => e.date <= through).map((e) => e.err));

  // ── strategies
  const trades: Trade[] = [];
  const active: Record<Strategy, Set<string>> = { 'D-1': new Set(), D0: new Set(), OBS: new Set() };
  const counts = { noTape: 0, warmup: 0, noForecast: 0, unfilled: 0, outOfRange: 0, priced: 0 };
  const brier: Record<Decision, { model: number; market: number; n: number }> = { 'D-1': { model: 0, market: 0, n: 0 }, D0: { model: 0, market: 0, n: 0 } };
  const absErr: Record<Decision, number[]> = { 'D-1': [], D0: [] };
  const deadThatWon: string[] = [];
  /** Buckets a report killed; of those, ones whose NO traded in the window; and at ≤ --obs-max-price. */
  const obsFunnel = { killed: 0, traded: 0, cheap: 0 };

  done = 0;
  await pool(ladders, 4, async (l) => {
    const st = stations.get(l.station);
    let tape: Tape[] | null = null;
    try {
      tape = await eventTape(l);
    } catch (err) {
      console.log(`\n  ${l.slug}: trades ${err instanceof Error ? err.message : String(err)}`);
    }
    process.stdout.write(`\r  ladders priced: ${++done}/${ladders.length}`);
    if (!st || !tape) {
      counts.noTape++;
      return;
    }
    const byToken = new Map<string, Tape[]>();
    for (const b of l.buckets) byToken.set(b.conditionId, tape.filter((r) => r.a === b.yes || r.a === b.no));
    const tapeOf = (b: Bucket): Tape[] => byToken.get(b.conditionId) ?? [];

    // Forecast strategies.
    for (const { strategy, dayOffset } of DECISIONS) {
      const f = st.fc[strategy].get(l.date);
      if (!f) {
        counts.noForecast++;
        continue;
      }
      // Trained only on days settled by the decision: up to the day before it.
      const decideDate = addDays(l.date, dayOffset);
      const through = addDays(decideDate, -1);
      const own = (errs.get(errKey(l.station, strategy, l.kind)) ?? []).filter((e) => e.date <= through).slice(-TRAIN_DAYS).map((e) => e.err);
      if (own.length < MIN_TRAIN) {
        counts.warmup++;
        continue;
      }
      const pooled = sd(allErrs(strategy, l.kind, through));
      const n = own.length;
      const sigma = Math.max(SIGMA_FLOOR_C, Math.sqrt((n * sd(own) ** 2 + SHRINK * pooled ** 2) / (n + SHRINK)) * Math.sqrt(1 + 1 / n));
      const mu = (l.kind === 'high' ? f.max : f.min) + mean(own);
      const truth = st.truth.get(l.date);
      if (truth) absErr[strategy].push(Math.abs((l.kind === 'high' ? truth.max : truth.min) - mu));

      const decideMs = localToUtcMs(decideDate, DECIDE_HOUR, st.tz);
      // What the day's reports have shown by the decision moment bounds it (D0 only: D-1 decides the day before).
      const seen = st.obs.filter((o) => o.date === l.date && o.receiptMs <= decideMs).map((o) => o.c);
      const atLeast = l.kind === 'high' && seen.length ? Math.max(...seen) : -Infinity;
      const atMost = l.kind === 'low' && seen.length ? Math.min(...seen) : Infinity;
      const raw = l.buckets.map((b) => bucketProbabilityGiven(b, mu, sigma, atLeast, atMost));
      const total = raw.reduce((a, b) => a + b, 0) || 1;
      const fromS = Math.floor(decideMs / 1000) + LATENCY_S;
      active[strategy].add(l.date);
      counts.priced++;

      l.buckets.forEach((b, i) => {
        const qYes = raw[i]! / total;
        const mkt = marketYes(tapeOf(b), b, Math.floor(decideMs / 1000));
        if (mkt !== null) {
          const y = b.won ? 1 : 0;
          brier[strategy].model += (qYes - y) ** 2;
          brier[strategy].market += (mkt - y) ** 2;
          brier[strategy].n++;
        }
        let best: Trade | null = null;
        let filled = false;
        for (const side of ['YES', 'NO'] as const) {
          const fill = firstFill(tapeOf(b), b, side, fromS);
          if (!fill) continue;
          filled = true;
          if (fill.p < PRICE_MIN || fill.p > PRICE_MAX) continue;
          const q = side === 'YES' ? qYes : 1 - qYes;
          const net = netShares(fill.p, b.fee);
          const ev = q * net - 1;
          const won = side === 'YES' ? b.won : !b.won;
          if (!best || ev > best.ev) {
            best = {
              strategy,
              ladder: l.id,
              slug: l.slug,
              city: l.city,
              kind: l.kind,
              date: l.date,
              bucket: b.title,
              side,
              price: fill.p,
              q,
              ev,
              fee: b.fee,
              won,
              pnl: won ? net - 1 : -1,
              at: new Date(fill.t * 1000).toISOString(),
            };
          }
        }
        if (!filled) counts.unfilled++;
        else if (!best) counts.outOfRange++;
        else if (best.ev >= EV_GRID[0]!) trades.push(best);
      });
    }

    // Dead buckets. A check at fixed hours found them all at 99.9c already (the
    // 11-17 smoke run: 6 fills in 14 days of NYC and London), so the only moment
    // that can pay is just after the report that kills a bucket is published.
    // Each report that moves the day's extreme is a decision moment, at its
    // aviationweather.gov receipt time.
    const unit = l.unit;
    const bought = new Set<string>();
    const killed = new Set<string>();
    const day = st.obs.filter((o) => o.date === l.date);
    if (day.length) active.OBS.add(l.date);
    let ext: number | null = null;
    for (const o of day) {
      const next: number = ext === null ? o.c : l.kind === 'high' ? Math.max(ext, o.c) : Math.min(ext, o.c);
      if (next === ext) continue;
      ext = next;
      const v = qualifyingValue(ext, unit);
      const receiptS = Math.floor(o.receiptMs / 1000);
      for (const b of l.buckets) {
        if (bought.has(b.conditionId)) continue;
        // The day's high can only rise from here and its low only fall, and rounding keeps the order.
        const dead = l.kind === 'high' ? b.hi < v : b.lo > v;
        if (!dead) continue;
        if (!killed.has(b.conditionId)) {
          killed.add(b.conditionId);
          obsFunnel.killed++;
        }
        const fill = firstFill(tapeOf(b), b, 'NO', receiptS + LATENCY_S);
        if (!fill) continue;
        obsFunnel.traded++;
        if (fill.p > OBS_MAX_PRICE) continue;
        obsFunnel.cheap++;
        bought.add(b.conditionId);
        const net = netShares(fill.p, b.fee);
        const won = !b.won;
        const hour = localHour(o.receiptMs, st.tz);
        if (!won) deadThatWon.push(`${l.slug} ${b.title} after the ${hour}h report (seen ${v}°${unit})`);
        trades.push({
          strategy: 'OBS',
          ladder: l.id,
          slug: l.slug,
          city: l.city,
          kind: l.kind,
          date: l.date,
          bucket: b.title,
          side: 'NO',
          price: fill.p,
          q: 1,
          ev: net - 1,
          fee: b.fee,
          won,
          pnl: won ? net - 1 : -1,
          at: new Date(fill.t * 1000).toISOString(),
          hour,
          lagS: fill.t - receiptS,
        });
      }
    }
  });
  process.stdout.write('\n\n');

  // ── report
  const skippedLine = Object.entries(skipped)
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');
  if (skippedLine) console.log(`Ladders skipped: ${skippedLine}`);
  console.log(
    `Settlement check: our METAR reading picks the market's winner on ${agreed}/${checked} ladders (${checked ? ((agreed / checked) * 100).toFixed(1) : '0'}%)` +
      (checked < ladders.length ? `; ${ladders.length - checked} had incomplete reports` : ''),
  );
  for (const m of mismatches.slice(0, 8)) console.log(`  ✗ ${m}`);
  if (mismatches.length > 8) console.log(`  … ${mismatches.length - 8} more in the JSON`);
  console.log(
    `Forecast after station bias, mean abs error: ${DECISIONS.map(({ strategy: s }) => `${s} ${mean(absErr[s]).toFixed(2)}°C (n ${absErr[s].length})`).join(', ')}`,
  );
  for (const { strategy: s } of DECISIONS) {
    const b = brier[s];
    if (b.n) console.log(`Brier ${s} (lower is better): model ${(b.model / b.n).toFixed(4)} vs market ${(b.market / b.n).toFixed(4)} on ${b.n} buckets`);
  }
  console.log(
    `Ladders without trades ${counts.noTape}, forecast slots in warm-up ${counts.warmup}, without forecast ${counts.noForecast}; buckets with no fill in ${FILL_WINDOW_S / 60} min ${counts.unfilled}, filled only outside ${PRICE_MIN}-${PRICE_MAX} ${counts.outOfRange}\n`,
  );

  const output: Record<string, unknown> = {
    generatedAt: new Date().toISOString(),
    window: { first, last, days: DAYS },
    settings: {
      latencyS: LATENCY_S,
      fillWindowS: FILL_WINDOW_S,
      decideHour: DECIDE_HOUR,
      minEv: MIN_EV,
      priceRange: [PRICE_MIN, PRICE_MAX],
      warmup: MIN_TRAIN,
      models: MODELS,
      runHours: RUN_HOURS,
      publishDelayH: PUBLISH_DELAY_MS / HOUR_MS,
      obsMaxPrice: OBS_MAX_PRICE,
      cities: CITIES ? [...CITIES] : 'all',
      kind: KIND,
    },
    settlementCheck: { checked, agreed, mismatches },
    brier,
    counts,
    strategies: {} as Record<string, unknown>,
  };
  const strategies = output.strategies as Record<string, unknown>;

  const titles: Record<Strategy, string> = {
    'D-1': `D-1 forecast, decided ${DECIDE_HOUR}:00 local the day before (${PRICE_MIN}-${PRICE_MAX})`,
    D0: `D0 forecast, decided ${DECIDE_HOUR}:00 local on the day, given its reports so far (${PRICE_MIN}-${PRICE_MAX})`,
    OBS: `OBS dead buckets (NO at ≤ ${OBS_MAX_PRICE}), bought after each report that kills one`,
  };
  for (const { strategy: s } of DECISIONS) {
    const all =trades.filter((t) => t.strategy === s);
    const days = active[s].size;
    console.log(`${titles[s]}  (${days} days with a price)`);
    console.log(HEADER);
    const sweep: Record<string, Summary> = {};
    for (const thr of EV_GRID) {
      const sel = all.filter((t) => t.ev >= thr);
      sweep[String(thr)] = summarize(sel, days);
      console.log(row(`EV ≥ ${pct(thr)}${thr === MIN_EV ? ' *' : ''}`, sweep[String(thr)]!));
    }
    const head = all.filter((t) => t.ev >= MIN_EV);
    const halfDate = addDays(first, Math.floor(DAYS / 2));
    const firstHalf = head.filter((t) => t.date < halfDate);
    const secondHalf = head.filter((t) => t.date >= halfDate);
    const dayCount = (ts: Trade[]): number => new Set(ts.map((t) => t.date)).size;
    console.log(`  at * (EV ≥ ${pct(MIN_EV)}): halves, sides, price bands, kinds`);
    console.log(row(`  < ${halfDate}`, summarize(firstHalf, dayCount(firstHalf))));
    console.log(row(`  ≥ ${halfDate}`, summarize(secondHalf, dayCount(secondHalf))));
    for (const [k, ts] of groupBy(head, (t) => t.side)) console.log(row(`  ${k}`, summarize(ts, days)));
    for (const [k, ts] of groupBy(head, (t) => band(t.price))) console.log(row(`  ${k.slice(2)}`, summarize(ts, days)));
    for (const [k, ts] of groupBy(head, (t) => t.kind)) console.log(row(`  ${k}s`, summarize(ts, days)));
    const cities = [...groupBy(head, (t) => t.city).entries()].map(([c, ts]) => ({ city: c, ...summarize(ts, days) })).sort((a, b) => b.pnl - a.pnl);
    console.log(`  cities, best: ${cities.slice(0, 5).map((c) => `${c.city} ${usd(c.pnl)} (${c.trades})`).join(', ')}`);
    console.log(`  cities, worst: ${cities.slice(-5).reverse().map((c) => `${c.city} ${usd(c.pnl)} (${c.trades})`).join(', ')}\n`);
    strategies[s] = { sweep, halves: { split: halfDate, first: summarize(firstHalf, dayCount(firstHalf)), second: summarize(secondHalf, dayCount(secondHalf)) }, cities };
  }

  const obs = trades.filter((t) => t.strategy === 'OBS');
  console.log(`${titles.OBS}  (${active.OBS.size} days with reports)`);
  console.log(HEADER);
  console.log(row('all', summarize(obs, active.OBS.size)));
  const lagBand = (s: number): string => (s < 60 ? 'a <1 min' : s < 300 ? 'b 1-5 min' : s < 1800 ? 'c 5-30 min' : 'd 30+ min');
  for (const [k, ts] of groupBy(obs, (t) => lagBand(t.lagS ?? 0))) console.log(row(`  fill ${k.slice(2)}`, summarize(ts, active.OBS.size)));
  for (const [k, ts] of groupBy(obs, (t) => band(t.price))) console.log(row(`  ${k.slice(2)}`, summarize(ts, active.OBS.size)));
  for (const [k, ts] of groupBy(obs, (t) => t.kind)) console.log(row(`  ${k}s`, summarize(ts, active.OBS.size)));
  console.log(
    `  buckets killed by a report ${obsFunnel.killed}; NO traded within ${FILL_WINDOW_S / 60} min after ${obsFunnel.traded}; at ≤ ${OBS_MAX_PRICE} ${obsFunnel.cheap}`,
  );
  console.log(`  dead buckets that won: ${deadThatWon.length}${deadThatWon.length ? ' (a correction, an erroneous report, or our reading of the rules is wrong)' : ''}`);
  for (const d of deadThatWon.slice(0, 8)) console.log(`  ✗ ${d}`);
  strategies.OBS = { all: summarize(obs, active.OBS.size), funnel: obsFunnel, deadThatWon };

  output.trades = trades;
  writeFileAtomic(OUT, JSON.stringify(output, null, 1));
  console.log(`\nEvery trade and summary: ${OUT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
