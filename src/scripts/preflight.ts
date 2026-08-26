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
import { EXCHANGE_ADDRESS } from '../copy/onchain.js';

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
const BALANCE_OF = ERC20;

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

  // ── 1. credentials ──────────────────────────────────────────────────
  console.log('CREDENTIALS');
  let signer: string | null = null;

  if (!cfg.copyPrivateKey) {
    if (live.length > 0) {
      fail(
        'COPY_PRIVATE_KEY is empty but a bot is set to LIVE',
        'The runner disables that bot at startup AND persists the disable, so adding the key later\n' +
          '      is not enough — you would also need /copy<N> on. Set the key first.',
      );
    } else {
      ok('COPY_PRIVATE_KEY empty', '(fine — every bot is paper)');
    }
  } else {
    try {
      const key = cfg.copyPrivateKey.startsWith('0x') ? cfg.copyPrivateKey : `0x${cfg.copyPrivateKey}`;
      signer = privateKeyToAccount(key as `0x${string}`).address;
      ok('COPY_PRIVATE_KEY parses', `signer ${signer}`);
    } catch (err) {
      fail('COPY_PRIVATE_KEY is not a valid private key', err instanceof Error ? err.message : String(err));
    }
  }

  if (!cfg.copyFunder) {
    if (live.length > 0) fail('COPY_FUNDER is empty but a bot is set to LIVE');
    else ok('COPY_FUNDER empty', '(fine — every bot is paper)');
  } else {
    ok('COPY_FUNDER set', cfg.copyFunder);
  }

  if (signer && cfg.copyFunder && signer.toLowerCase() === cfg.copyFunder.toLowerCase()) {
    // Signer == funder means a plain EOA, which is signature type 0.
    if (cfg.copySignatureType !== 0) {
      fail(
        `signer and funder are the same address but COPY_SIGNATURE_TYPE=${cfg.copySignatureType}`,
        'Same address means a plain EOA — that is type 0. Types 1–3 expect a proxy funder\n' +
          '      distinct from the signer, and orders will be rejected as unauthorised.',
      );
    } else ok('signer is the funder', 'plain EOA, consistent with sigType 0');
  } else if (signer && cfg.copyFunder) {
    if (cfg.copySignatureType === 0) {
      fail(
        `signer and funder differ but COPY_SIGNATURE_TYPE=0`,
        'Type 0 signs for the signer itself. With a separate funder use 1 (legacy email proxy),\n' +
          '      2 (browser Safe), or 3 (Deposit Wallet — required for CLOB V2 on new accounts).',
      );
    } else {
      const kind =
        cfg.copySignatureType === 1
          ? 'legacy email/Magic proxy'
          : cfg.copySignatureType === 2
            ? 'Gnosis Safe'
            : 'Deposit Wallet (POLY_1271)';
      ok(`signer signs for the funder proxy`, `sigType ${cfg.copySignatureType} (${kind})`);
      // Whether the signer really controls this funder is settled under AUTH,
      // where deriving the API key either succeeds or does not.
      console.log('     (the signer→funder link is proved under AUTH below)');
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
  if (cfg.copyPrivateKey && cfg.copyFunder) {
    try {
      const { ClobClient, Chain } = await import('@polymarket/clob-client-v2');
      const { createWalletClient } = await import('viem');
      const key = cfg.copyPrivateKey.startsWith('0x') ? cfg.copyPrivateKey : `0x${cfg.copyPrivateKey}`;
      const account = privateKeyToAccount(key as `0x${string}`);
      // Must be a WalletClient, not a bare Account — see the note in clob.ts.
      const wallet = createWalletClient({ account, chain: polygon, transport: http() });

      const bootstrap = new ClobClient({
        host: 'https://clob.polymarket.com',
        chain: Chain.POLYGON,
        signer: wallet,
        signatureType: cfg.copySignatureType,
        funderAddress: cfg.copyFunder,
      });
      await bootstrap.createOrDeriveApiKey();
      ok('API credentials derived', 'the signer controls this funder');
    } catch (err) {
      fail(
        'could not authenticate with Polymarket',
        `${err instanceof Error ? err.message : String(err)}\n` +
          '      The signer does not control COPY_FUNDER, so every order would be rejected.',
      );
    }
  } else {
    console.log('  — skipped, no credentials configured');
  }

  // ── 4. funds ────────────────────────────────────────────────────────
  //
  // Read from the collateral token itself, not from the CLOB's
  // /balance-allowance: that endpoint still answers for the legacy collateral
  // and reports a flat zero for a funded pUSD account. Believing it would have
  // meant calling a ready account unfunded on the day it went live.
  console.log('\nFUNDS');
  let tradeable: number | null = null;
  if (chainOk && cfg.copyFunder) {
    const funder = cfg.copyFunder as `0x${string}`;
    try {
      const raw = (await client.readContract({
        address: PUSD,
        abi: ERC20,
        functionName: 'balanceOf',
        args: [funder],
      })) as bigint;
      tradeable = Number(formatUnits(raw, 6));

      if (tradeable > 0) ok(`pUSD balance ${money(tradeable)}`, 'Polymarket USD — the live collateral');
      else if (enabledLive.length > 0) fail('no pUSD collateral', 'Every live order will fail until the account is funded.');
      else warn('no pUSD collateral', 'Fund the account before switching a bot to live.');
    } catch {
      warn('could not read the pUSD balance');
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
      if (enabledLive.length > 0) fail('no exchange approvals', detail);
      else warn('no exchange approvals', detail);
    } else if (approved < EXCHANGES.length) {
      warn(`only ${approved} of ${EXCHANGES.length} exchanges approved`, 'Markets on the unapproved ones will fail.');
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
      if (legacy > 0) warn(`${money(legacy)} of legacy USDC.e is sitting on the proxy`, 'Polymarket now trades pUSD; this is not usable collateral.');
    } catch {
      // Not worth a warning — the legacy balance is informational only.
    }
  } else if (!cfg.copyFunder) {
    console.log('  — skipped, no funder configured');
  } else {
    console.log('  — skipped, RPC unavailable');
  }

  // ── 4. bots ─────────────────────────────────────────────────────────
  console.log('\nBOTS');
  console.log(
    `  ${'#'.padEnd(3)}${'label'.padEnd(26)}${'mode'.padEnd(11)}${'money'.padEnd(8)}${'on'.padEnd(5)}` +
      `${'min$'.padStart(7)}${'open'.padStart(6)}${'day$'.padStart(7)}${'slip'.padStart(6)}`,
  );
  for (const b of cfg.copyBots) {
    console.log(
      `  ${String(b.id).padEnd(3)}${b.label.slice(0, 25).padEnd(26)}${b.mode.padEnd(11)}` +
        `${(b.paper ? 'paper' : 'LIVE').padEnd(8)}${(b.enabled ? 'yes' : 'no').padEnd(5)}` +
        `${String(b.minCopyUsd).padStart(7)}${String(b.maxOpenPositions).padStart(6)}` +
        `${String(b.dailySpendLimitUsd).padStart(7)}${`${b.maxSlippageCents}¢`.padStart(6)}`,
    );
  }

  console.log('');
  if (live.length === 0) {
    ok('every bot is on paper', 'no real money can move');
  } else if (live.length === 1) {
    ok(`exactly one live bot: ${live[0]?.label}`);
  } else {
    warn(
      `${live.length} bots are LIVE simultaneously`,
      `They share one funder and one balance: ${live.map((b) => b.label).join(', ')}.\n` +
        '      Start with one so a bad result is attributable.',
    );
  }

  // The real exposure ceiling, which is not any one bot's limit.
  const worstDay = enabledLive.reduce((s, b) => s + b.dailySpendLimitUsd, 0);
  const worstOpen = enabledLive.reduce((s, b) => s + b.maxOpenPositions * b.sizeUsd, 0);
  if (enabledLive.length > 0) {
    console.log(`  worst-case spend in one day across live bots: ${money(worstDay)}`);
    console.log(`  worst-case capital tied up in positions:      ${money(worstOpen)}`);
    if (tradeable !== null && tradeable > 0 && worstDay > tradeable) {
      warn(
        `the daily limit (${money(worstDay)}) is larger than the balance (${money(tradeable ?? 0)})`,
        'Not unsafe — orders simply fail once the money runs out — but the balance, not the\n' +
          '      config, is what is actually capping you, and failed orders look like errors.',
      );
    }
  }

  // ── 5. settings worth a second look before live ─────────────────────
  console.log('\nSETTINGS');
  if (cfg.dryRun) warn('DRY_RUN=true', 'Alerts print to the console instead of Telegram.');
  else ok('DRY_RUN=false', 'alerts go to Telegram');

  for (const b of enabledLive) {
    if (b.exitMode === 'manual') {
      ok(`${b.label}: exits manual`, 'positions close only at settlement — expected for these targets');
    }
    if (b.sizeUsd > 5) warn(`${b.label}: COPY_SIZE_USD is $${b.sizeUsd}`, 'Larger than the $1 the targets were screened at.');
    if (b.maxSlippageCents >= 10) warn(`${b.label}: MAX_SLIPPAGE_CENTS is ${b.maxSlippageCents}`, 'That is a wide allowance.');
  }
  if (cfg.maxBuyPrice >= 1) warn('MAX_BUY_PRICE is disabled', 'A buy at 99c risks a dollar to make a cent.');
  else ok(`MAX_BUY_PRICE ${cfg.maxBuyPrice}`);

  if (cfg.telegramAdminIds.size === 0) {
    warn('TELEGRAM_ADMIN_IDS is empty', 'Commands are disabled — you could not /kill a running bot from Telegram.');
  } else ok(`${cfg.telegramAdminIds.size} Telegram admin(s)`, '/kill is available');

  ok(`watching ${cfg.copyWallets.length} wallet(s) on-chain`, `at ${EXCHANGE_ADDRESS.slice(0, 10)}…`);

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
