/**
 * Checks for the target P&L history store (lib/target-pnl.ts). Run from apps/dashboard:
 *   npx tsx lib/target-pnl.check.ts
 *
 * Always on a NEW, empty PGlite folder under the OS temp dir - never the
 * dashboard's own store, which must not be opened beside the running server
 * (2026-11-06: the store never opened again).
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'dash-tpnl-check-'));
process.env.DATABASE_URL = `pglite:${join(dir, 'db')}`;
delete process.env.POSTGRES_URL;

const w = '0xaaaa00000000000000000000000000000000000a';
const day = (category: string, d: string, pnl: number, wins = 0, losses = 0, fees = 0) => ({
  wallet: w.toUpperCase(),
  category,
  day: d,
  pnl,
  fees,
  wins,
  losses,
  positions: wins + losses,
});

async function main(): Promise<void> {
  // Imported only now, after DATABASE_URL points at the temp folder.
  const { getTargetPnl, storeTargetPnl, targetPnlWallets } = await import('./target-pnl');
  const { resetSql } = await import('./sql');
  try {
    // Rows before the wallet is synced: stored, but the card keeps the live series.
    await storeTargetPnl({ days: [day('esports', '2026-11-10', -10, 1, 1, 0.5), day('sports', '2026-11-10', -4, 0, 1)], synced: [] });
    assert.equal(await getTargetPnl(w, 'esports'), null, 'not synced yet: the card falls back');
    assert.deepEqual(await targetPnlWallets(), [w], 'held wallets are reported lowercase');

    await storeTargetPnl({
      days: [day('other', '2026-11-09', 10, 2), day('sports', '2026-11-12', 5, 1)],
      synced: [{ wallet: w, syncedAt: Date.UTC(2026, 10, 17) }],
    });
    const esports = await getTargetPnl(w, 'esports');
    assert.ok(esports);
    assert.deepEqual(esports.days, { '2026-11-10': [-10, 0.5] }, 'an esports card sees esports only');
    assert.equal(esports.wins + esports.losses, 2);
    assert.equal(esports.syncedAt, Date.UTC(2026, 10, 17));
    const sports = await getTargetPnl(w, 'sports');
    assert.deepEqual(sports?.days, { '2026-11-10': [-4, 0], '2026-11-12': [5, 0] });
    const whole = await getTargetPnl(w, null);
    assert.deepEqual(
      whole?.days,
      { '2026-11-09': [10, 0], '2026-11-10': [-14, 0.5], '2026-11-12': [5, 0] },
      'no category: every category summed',
    );

    // A changed day replaces the old figure; a day emptied to zero is no trading day.
    await storeTargetPnl({ days: [day('sports', '2026-11-12', 7, 1), day('sports', '2026-11-10', 0)], synced: [] });
    assert.deepEqual((await getTargetPnl(w, 'sports'))?.days, { '2026-11-12': [7, 0] });

    // The same key twice in one push (a resend beside a fresh change) must not fail the upsert.
    await storeTargetPnl({ days: [day('weather', '2026-11-11', 1, 1), day('weather', '2026-11-11', 1, 1)], synced: [] });
    assert.deepEqual((await getTargetPnl(w, 'weather'))?.days, { '2026-11-11': [1, 0] });

    // Junk is dropped, not stored.
    assert.equal(await storeTargetPnl({ days: [{ wallet: 'nope', category: 'esports', day: '2026-11-10', pnl: 1 }], synced: [] }), 0);
    assert.equal(await storeTargetPnl(null), 0);
    assert.equal(await storeTargetPnl({ days: [{ ...day('esports', 'yesterday', 1) }] }), 0);

    console.log('target-pnl checks passed');
  } finally {
    await resetSql();
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
