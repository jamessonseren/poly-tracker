/**
 * When a copy's cash comes back - the end MAX_DAYS_TO_END is measured to, in
 * the copier and in analyze-targets alike.
 *
 * Gamma's `endDate` is a placeholder for many match markets: ATP / ITF / WTA
 * tennis, table tennis, cricket, F1 weekends and some basketball leagues
 * (KBL, B.League) all end exactly 7 days after kickoff, though the match
 * resolves within hours (a 2026-11-16 ITF match kicked off 09:00 and closed
 * 12:29, its endDate 11-23). Read as is, a 3-day limit skipped every one of
 * them as if it were an outright: 261 match signals from 2026-11-06 to 11-16
 * across 15 paper bots and live slot 101 ("Helsinki: Luka Mikrut vs Michael
 * Agwi - market ends 7.0 days after the copy would be bought"), and the
 * review's grades left the same leagues out - 27% of sports 24h volume then.
 *
 * A game market - Gamma gives it a `sportsMarketType` (moneyline, spreads,
 * tennis_set_handicap, cs2_odd_even_total_kills ...) and a kickoff - ends
 * MATCH_HOLD_MS after kickoff, or at its endDate when that is sooner. Outrights
 * carry no sportsMarketType (all 19,187 sports/esports outrights active on
 * 2026-11-15; the 312 with a kickoff were "League: Winner" markets ~290 days
 * out), so they keep their endDate and stay skipped.
 *
 * Multi-day cricket really does hold cash for 4-5 days, and its endDate is the
 * same 7-day placeholder; its markets ("Will South Africa win?") do not say so,
 * only the event title does ("Test Match: ...", "Sheffield Shield: ...").
 */
export const MATCH_HOLD_MS = 86_400_000;
/** A Test or first-class cricket match: up to five days of play. */
export const MULTI_DAY_HOLD_MS = 5 * 86_400_000;
/** Event titles of cricket formats played over several days. */
export const MULTI_DAY_RE = /\b(Test|Ranji Trophy|Sheffield Shield|County Championship|Plunket Shield|Duleep Trophy|Quaid-e-Azam|First[- ]Class)\b/i;

export interface MarketEnd {
  /** Gamma endDate, unix ms; 0 when absent. */
  endMs: number;
  /** Kickoff (Gamma gameStartTime), unix ms; 0 when the market is not a fixture. */
  gameStartMs: number;
  /** Gamma sportsMarketType; empty for outrights and non-sports markets. */
  sportsMarketType?: string;
  /** The event's title, which names the cricket format. */
  eventTitle?: string;
}

/** Unix ms the copy's cash is expected back; 0 when unknown (no endDate and not a game market). */
export function expectedEndMs(m: MarketEnd): number {
  if (!m.sportsMarketType || !(m.gameStartMs > 0)) return m.endMs;
  const hold = MULTI_DAY_RE.test(m.eventTitle ?? '') ? MULTI_DAY_HOLD_MS : MATCH_HOLD_MS;
  const est = m.gameStartMs + hold;
  return m.endMs > 0 ? Math.min(m.endMs, est) : est;
}
