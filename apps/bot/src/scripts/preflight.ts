/**
 * Everything that should be true before real money moves.
 *
 * Going live is the one transition this bot cannot undo, and most of what makes
 * it go wrong is invisible from the config file alone: a signer that does not
 * control the funder, an RPC on the wrong chain, a daily limit that is a
 * multiple of the actual balance. Each check here is one of those.
 *
 * NEVER prints the private key. It derives the signer address from it, which is
 * public, and reports nothing else.
 *
 *   npx tsx src/scripts/preflight.ts
 */
import { createPublicClient, formatUnits, http, webSocket } from 'viem';
import { polygon } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { ConfigError, loadConfig } from '../config.js';
import { COLLATERAL_TOKEN } from '../copy/collateral.js';
import { EXCHANGE_ADDRESSES } from '../copy/onchain.js';
import { checkLivePromotion, formatPromotion, PROMOTION_RULE } from '../copy/promotion.js';
import { applyLiveOverlay, applyPausedTargets } from '../registry.js';
import { walletLabel } from '../format.js';
import { Store } from '../store.js';

/**
 * What Polymarket ACTUALLY settles in today: "Polymarket USD" (pUSD), 6dp.
 *
 * Not USDC.e. The venue migrated, and the difference is not cosmetic - an
 * account with $9.79 of pUSD and unlimited approvals reads as $0.00 and
 * "no funds" if you check USDC.e, which is exactly the wrong conclusion to
 * draw the day before going live. Confirmed by decoding a real fill: the
 * proxy paid and was paid in this token.
 *
 */
const PUSD = COLLATERAL_TOKEN;
/** Legacy collateral, still reported for context so a migration is visible. */
const USDC_E = '0x2791bca1f2de4661ed88a30c99a7a9449aa84174' as const;

/** The three contracts that must be approved to move collateral. */
const EXCHANGES = [
  ['CTF Exchange', '0xE111180000d2663C0091e4f400237545B87B996B'],
  ['Neg Risk Exchange', '0xd91E80cF2E7be2e162c6513ceD06f1dD0dA35296'],
  ['Neg Risk Adapter', '0xe2222d279d744050d28e00520010520000310F59'],
] as const;

const ERC20 = [
  {
    name: 'balanceOf',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: 'a', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    name: 'allowance',
    type: 'function',
    stateMutability: 'view',
    inputs: [
      { name: 'o', type: 'address' },
      { name: 's', type: 'address' },
    ],
    outputs: [{ name: '', type: 'uint256' }],
  },
] as const;

let fails = 0;
let warns = 0;

const ok = (msg: string, detail = ''): void => console.log(`  ✅ ${msg}${detail ? `  ${detail}` : ''}`);
const warn = (msg: string, detail = ''): void => {
  warns++;
  console.log(`  ⚠️  ${msg}${detail ? `\n      ${detail}` : ''}`);
};
const fail = (msg: string, detail = ''): void => {
  fails++;
  console.log(`  ⛔ ${msg}${detail ? `\n      ${detail}` : ''}`);
};

const money = (v: number): string => `$${v.toFixed(2)}`;

async function main(): Promise<void> {
  console.log('\n═══ PREFLIGHT ═══════════════════════════════════════════════════\n');

  let cfg;
  try {
    cfg = loadConfig();
  } catch (err) {
    console.log(`  ⛔ config refused to load\n      ${err instanceof ConfigError ? err.message : String(err)}`);
    process.exit(1);
  }

  const live = cfg.copyBots.filter((b) => !b.paper);
  const enabledLive = live.filter((b) => b.enabled);

  // Distinct live accounts (same key+funder+sigType collapse to one).
  type LiveAccount = {
    label: string;
    privateKey: string;
    funder: string;
    signatureType: number;
    bots: typeof live;
  };
  const accountMap = new Map<string, LiveAccount>();
  for (const b of live) {
    if (!b.privateKey || !b.funder) continue;
    const normKey = b.privateKey.startsWith('0x') ? b.privateKey.toLowerCase() : `0x${b.privateKey.toLowerCase()}`;
    const id = `${b.funder}|${b.signatureType}|${normKey}`;
    const existing = accountMap.get(id);
    if (existing) existing.bots.push(b);
    else {
      accountMap.set(id, {
        label: b.funder.slice(0, 10) + '…',
        privateKey: b.privateKey,
        funder: b.funder,
        signatureType: b.signatureType,
        bots: [b],
      });
    }
  }
  const accounts = [...accountMap.values()];

  // ── 1. credentials ──────────────────────────────────────────────────
  console.log('CREDENTIALS');

  if (live.length === 0) {
    ok('no live bots', '(fine — every bot is paper)');
  }

  for (const b of live) {
    const tag = b.label;
    if (!b.privateKey) {
      fail(
        `${tag}: private key missing`,
        'Set COPY_PRIVATE_KEY or COPY<N>_PRIVATE_KEY. The runner disables this bot at startup\n' +
          '      AND persists the disable, so adding the key later also needs /copy<N> on.',
      );
      continue;
    }
    if (!b.funder) {
      fail(`${tag}: funder missing`, 'Set COPY_FUNDER or COPY<N>_FUNDER.');
      continue;
    }
    let signer: string;
    try {
      const key = b.privateKey.startsWith('0x') ? b.privateKey : `0x${b.privateKey}`;
      signer = privateKeyToAccount(key as `0x${string}`).address;
      ok(`${tag}: key parses`, `signer ${signer} · funder ${b.funder}`);
    } catch (err) {
      fail(`${tag}: private key is invalid`, err instanceof Error ? err.message : String(err));
      continue;
    }

    if (signer.toLowerCase() === b.funder.toLowerCase()) {
      if (b.signatureType !== 0) {
        fail(
          `${tag}: signer and funder are the same but SIGNATURE_TYPE=${b.signatureType}`,
          'Same address means a plain EOA — that is type 0. Types 1–3 expect a proxy funder\n' +
            '      distinct from the signer, and orders will be rejected as unauthorised.',
        );
      } else ok(`${tag}: signer is the funder`, 'plain EOA, consistent with sigType 0');
    } else if (b.signatureType === 0) {
      fail(
        `${tag}: signer and funder differ but SIGNATURE_TYPE=0`,
        'Type 0 signs for the signer itself. With a separate funder use 1 (legacy email proxy),\n' +
          '      2 (browser Safe), or 3 (Deposit Wallet — required for CLOB V2 on new accounts).',
      );
    } else {
      const kind =
        b.signatureType === 1
          ? 'legacy email/Magic proxy'
          : b.signatureType === 2
            ? 'Gnosis Safe'
            : 'Deposit Wallet (POLY_1271)';
      ok(`${tag}: proxy funder`, `sigType ${b.signatureType} (${kind})`);
    }
  }

  // ── 2. chain ────────────────────────────────────────────────────────
  console.log('\nCHAIN');
  const url = cfg.polygonRpcUrl;
  const useWs = url.startsWith('ws');
  ok(`transport ${useWs ? 'websocket' : 'http polling'}`, useWs ? '' : '← http adds seconds of latency; prefer wss://');
  if (!useWs) warn('POLYGON_RPC_URL is http(s)', 'The copy module polls instead of subscribing, which is slower.');

  const client = createPublicClient({ chain: polygon, transport: useWs ? webSocket(url) : http(url) });
  let chainOk = false;
  try {
    const id = await client.getChainId();
    if (id === polygon.id) {
      const block = await client.getBlockNumber();
      ok(`RPC serves Polygon (${id})`, `head block ${block}`);
      chainOk = true;
    } else {
      fail(`RPC serves chain ${id}, not Polygon (${polygon.id})`, 'A wrong-chain endpoint sees zero fills forever without ever erroring.');
    }
  } catch (err) {
    fail('RPC unreachable', err instanceof Error ? err.message : String(err));
  }

  // ── 3. auth ─────────────────────────────────────────────────────────
  //
  // Deriving the API key proves what no local check can: that this signer
  // really does control this funder. If it did not, every order would come
  // back unauthorised and a quiet bot would look identical to a patient one.
  console.log('\nAUTH');
  if (accounts.length === 0) {
    console.log('  — skipped, no live credentials configured');
  }
  for (const acct of accounts) {
    const who = acct.bots.map((b) => b.label).join(', ');
    try {
      const { ClobClient, Chain } = await import('@polymarket/clob-client-v2');
      const { createWalletClient } = await import('viem');
      const key = acct.privateKey.startsWith('0x') ? acct.privateKey : `0x${acct.privateKey}`;
      const account = privateKeyToAccount(key as `0x${string}`);
      // Must be a WalletClient, not a bare Account — see the note in clob.ts.
      const wallet = createWalletClient({ account, chain: polygon, transport: http() });

      const bootstrap = new ClobClient({
        host: 'https://clob.polymarket.com',
        chain: Chain.POLYGON,
        signer: wallet,
        signatureType: acct.signatureType,
        funderAddress: acct.funder,
      });
      await bootstrap.createOrDeriveApiKey();
      ok(`API credentials derived (${who})`, `funder ${acct.funder}`);
    } catch (err) {
      fail(
        `could not authenticate for ${who}`,
        `${err instanceof Error ? err.message : String(err)}\n` +
          '      The signer does not control this funder, so every order would be rejected.',
      );
    }
  }

  // ── 4. funds ────────────────────────────────────────────────────────
  //
  // Read from the collateral token itself, not from the CLOB's
  // /balance-allowance: that endpoint still answers for the legacy collateral
  // and reports a flat zero for a funded pUSD account. Believing it would have
  // meant calling a ready account unfunded on the day it went live.
  console.log('\nFUNDS');
  const tradeableByFunder = new Map<string, number>();
  if (!chainOk) {
    console.log('  — skipped, RPC unavailable');
  } else if (accounts.length === 0) {
    console.log('  — skipped, no live funder configured');
  } else {
    const seenFunders = new Set<string>();
    for (const acct of accounts) {
      if (seenFunders.has(acct.funder)) continue;
      seenFunders.add(acct.funder);
      const funder = acct.funder as `0x${string}`;
      const who = acct.bots.map((b) => b.label).join(', ');
      let tradeable: number | null = null;
      try {
        const raw = (await client.readContract({
          address: PUSD,
          abi: ERC20,
          functionName: 'balanceOf',
          args: [funder],
        })) as bigint;
        tradeable = Number(formatUnits(raw, 6));
        tradeableByFunder.set(acct.funder, tradeable);

        if (tradeable > 0) ok(`pUSD ${money(tradeable)} on ${funder.slice(0, 10)}…`, who);
        else if (acct.bots.some((b) => b.enabled)) fail(`no pUSD on ${funder.slice(0, 10)}… (${who})`, 'Every live order will fail until the account is funded.');
        else warn(`no pUSD on ${funder.slice(0, 10)}… (${who})`, 'Fund the account before switching a bot to live.');
      } catch {
        warn(`could not read the pUSD balance for ${funder.slice(0, 10)}…`);
      }

      // Approvals. An account can hold collateral and still be unable to trade,
      // and that failure is invisible from the app.
      let approved = 0;
      for (const [name, exchange] of EXCHANGES) {
        try {
          const raw = (await client.readContract({
            address: PUSD,
            abi: ERC20,
            functionName: 'allowance',
            args: [funder, exchange as `0x${string}`],
          })) as bigint;
          const v = Number(formatUnits(raw, 6));
          if (v > 0) approved++;
          console.log(`     ${v > 0 ? '✅' : '⛔'} ${name.padEnd(20)} ${v > 1e12 ? 'unlimited' : money(v)}`);
        } catch {
          warn(`could not read the ${name} allowance`);
        }
      }
      if (approved === 0) {
        const detail =
          'The exchanges cannot move this account\'s collateral. One manual trade in the\n' +
          '      Polymarket app sets all three approvals, once and permanently.';
        if (acct.bots.some((b) => b.enabled)) fail(`no exchange approvals (${who})`, detail);
        else warn(`no exchange approvals (${who})`, detail);
      } else if (approved < EXCHANGES.length) {
        warn(`only ${approved} of ${EXCHANGES.length} exchanges approved (${who})`, 'Markets on the unapproved ones will fail.');
      }

      // Legacy collateral, shown only if any is stranded there.
      try {
        const raw = (await client.readContract({
          address: USDC_E,
          abi: ERC20,
          functionName: 'balanceOf',
          args: [funder],
        })) as bigint;
        const legacy = Number(formatUnits(raw, 6));
        if (legacy > 0) warn(`${money(legacy)} of legacy USDC.e on ${funder.slice(0, 10)}…`, 'Polymarket now trades pUSD; this is not usable collateral.');
      } catch {
        // Not worth a warning — the legacy balance is informational only.
      }
    }
  }

  // ── 5. bots ─────────────────────────────────────────────────────────
  console.log('\nBOTS');
  console.log(
    `  ${'#'.padEnd(3)}${'label'.padEnd(18)}${'mode'.padEnd(11)}${'money'.padEnd(8)}${'on'.padEnd(5)}` +
      `${'funder'.padEnd(14)}${'min$'.padStart(7)}${'day$'.padStart(7)}`,
  );
  for (const b of cfg.copyBots) {
    const funder = b.paper ? '—' : b.funder ? `${b.funder.slice(0, 8)}…` : 'MISSING';
    console.log(
      `  ${String(b.id).padEnd(3)}${b.label.slice(0, 17).padEnd(18)}${b.mode.padEnd(11)}` +
        `${(b.paper ? 'paper' : 'LIVE').padEnd(8)}${(b.enabled ? 'yes' : 'no').padEnd(5)}` +
        `${funder.padEnd(14)}${String(b.minCopyUsd).padStart(7)}` +
        `${String(b.dailySpendLimitUsd).padStart(7)}`,
    );
  }

  console.log('');
  if (live.length === 0) {
    ok('every bot is on paper', 'no real money can move');
  } else {
    ok(`${accounts.length} live account(s) · ${live.length} live bot(s)`);
    for (const acct of accounts) {
      if (acct.bots.length > 1) {
        ok(
          `shared account ${acct.funder.slice(0, 10)}…`,
          `${acct.bots.map((b) => b.label).join(', ')} — each keeps its own P&L book`,
        );
      }
    }
  }

  // The real exposure ceiling, which is not any one bot's limit — group by funder.
  if (enabledLive.length > 0) {
    const byFunder = new Map<string, typeof enabledLive>();
    for (const b of enabledLive) {
      const f = b.funder ?? 'missing';
      const list = byFunder.get(f) ?? [];
      list.push(b);
      byFunder.set(f, list);
    }
    for (const [funder, bots] of byFunder) {
      const worstDay = bots.reduce((s, b) => s + b.dailySpendLimitUsd, 0);
      const worstOpen = bots.reduce((s, b) => s + b.maxOpenPositions * b.sizeUsd, 0);
      const tradeable = tradeableByFunder.get(funder) ?? null;
      console.log(`  account ${funder.slice(0, 10)}… (${bots.map((b) => b.label).join(', ')})`);
      console.log(`    worst-case spend in one day: ${money(worstDay)}`);
      console.log(`    worst-case capital in positions: ${money(worstOpen)}`);
      if (tradeable !== null && tradeable > 0 && worstDay > tradeable) {
        warn(
          `daily limit (${money(worstDay)}) > balance (${money(tradeable)}) on ${funder.slice(0, 10)}…`,
          'Not unsafe — orders simply fail once the money runs out — but the balance, not the\n' +
            '      config, is what is actually capping you, and failed orders look like errors.',
        );
      }
    }
  }

  // ── 5. settings worth a second look before live ─────────────────────
  console.log('\nSETTINGS');
  if (cfg.dryRun) warn('DRY_RUN=true', 'Alerts print to the console instead of Telegram.');
  else ok('DRY_RUN=false', 'alerts go to Telegram');

  for (const b of enabledLive) {
    if (b.exitMode === 'manual') {
      ok(`${b.label}: exits manual`, 'positions close only at settlement — expected for these targets');
    } else if (b.exitMode === 'flip') {
      ok(`${b.label}: exits flip`, 'held to settlement, except the old side is sold when a target flips to the other side');
    } else {
      warn(`${b.label}: exits auto`, 'Every sell is mirrored; that lost to holding on 2026-10-17 for most wallets.');
    }
    if (b.sizeUsd > 5) warn(`${b.label}: COPY_SIZE_USD is $${b.sizeUsd}`, 'Larger than the $1 the targets were screened at.');
    if (b.maxSlippageCents >= 10) warn(`${b.label}: MAX_SLIPPAGE_CENTS is ${b.maxSlippageCents}`, 'That is a wide allowance.');
  }
  if (cfg.maxBuyPrice >= 1) warn('MAX_BUY_PRICE is disabled', 'A buy at 99c risks a dollar to make a cent.');
  else ok(`MAX_BUY_PRICE ${cfg.maxBuyPrice}`);

  if (cfg.telegramAdminIds.size === 0) {
    warn('TELEGRAM_ADMIN_IDS is empty', 'Commands are disabled — you could not /kill a running bot from Telegram.');
  } else ok(`${cfg.telegramAdminIds.size} Telegram admin(s)`, '/kill is available');

  ok(
    `watching ${cfg.copyWallets.length} wallet(s) on-chain`,
    `across ${EXCHANGE_ADDRESSES.length} exchange(s): ${EXCHANGE_ADDRESSES.map((a) => `${a.slice(0, 10)}…`).join(' + ')}`,
  );

  // ── 6. each live target's paper record (promotion.ts) ─────────────
  if (live.length > 0) {
    console.log(
      `\nPAPER RECORD (≥${PROMOTION_RULE.minDays} days, ≥${PROMOTION_RULE.minClosed} closed, ` +
        `profitable overall and over the last ${PROMOTION_RULE.recentDays} days)`,
    );
    // Read-only use of the bot's database; safe while the bot runs (WAL).
    const store = new Store(cfg.dbPath);
    try {
      // Judged as the bot runs them: .env plus the targets approved by Telegram.
      applyLiveOverlay(cfg, store.listLiveTargets());
      applyPausedTargets(cfg, store.listPausedTargets());
      for (const c of checkLivePromotion(cfg, store)) {
        const line = formatPromotion(c, (w) => walletLabel(w, cfg));
        if (c.gaps.length === 0) ok(line);
        else warn(line, 'Copied live anyway - this warns, it does not block.');
      }
    } finally {
      store.close();
    }
  }

  // ── verdict ─────────────────────────────────────────────────────────
  console.log('\n═════════════════════════════════════════════════════════════════');
  if (fails > 0) {
    console.log(`⛔ ${fails} blocker(s) and ${warns} warning(s) — DO NOT go live yet.\n`);
    process.exit(1);
  }
  console.log(`✅ no blockers · ${warns} warning(s) to read before you flip it.\n`);
}

// A websocket transport holds the event loop open, so a clean run would hang
// here rather than exiting. Nothing is buffered by this point.
main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
