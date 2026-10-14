/**
 * Find a deposit that did not arrive where it was expected.
 *
 * A zero balance on the funder has several very different causes - money sent
 * to the signer EOA instead of the proxy, the wrong stablecoin, a proxy address
 * that is not the one Polymarket actually created, or simply a transfer that
 * has not landed. They look identical from the balance alone, so this reads the
 * chain rather than guessing: what each address holds, and every stablecoin
 * transfer either of them has been party to recently.
 *
 *   npx tsx src/scripts/trace-deposit.ts [--hours=48]
 */
import { createPublicClient, formatEther, formatUnits, parseAbiItem, webSocket, http } from 'viem';
import { polygon } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { loadConfig } from '../config.js';
import { formatDateTime } from '../time.js';

const argv = process.argv.slice(2);
const HOURS = Number(argv.find((a) => a.startsWith('--hours='))?.slice(8) ?? 48);

/** Alchemy and most providers cap a single getLogs range; stay well under it. */
const CHUNK = 2_000;

/**
 * How far back `hours` actually is, measured rather than assumed.
 *
 * A hardcoded block time silently shortens the search: Polygon is nearer 1.5s
 * than 2s, so "48 hours" of blocks was really covering 36 - and a window that
 * quietly stops short is the one way this tool could report "no deposit found"
 * about a deposit that is sitting right there.
 */
async function blocksBack(
  client: { getBlock: (a: { blockNumber: bigint }) => Promise<{ timestamp: bigint }> },
  head: bigint,
  hours: number,
): Promise<{ from: bigint; blockSeconds: number }> {
  const probe = head - 10_000n > 0n ? head - 10_000n : 1n;
  const [now, then] = await Promise.all([
    client.getBlock({ blockNumber: head }),
    client.getBlock({ blockNumber: probe }),
  ]);
  const blockSeconds = (Number(now.timestamp) - Number(then.timestamp)) / Number(head - probe);
  const span = BigInt(Math.round((hours * 3600) / Math.max(0.1, blockSeconds)));
  return { from: head - span > 0n ? head - span : 1n, blockSeconds };
}

const TOKENS = [
  { name: 'USDC.e', address: '0x2791bca1f2de4661ed88a30c99a7a9449aa84174', dp: 6 },
  { name: 'USDC', address: '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359', dp: 6 },
  { name: 'USDT', address: '0xc2132d05d31c914a87c6611c10748aeb04b58e8f', dp: 6 },
  { name: 'DAI', address: '0x8f3cf7ad23cd3cadbd9735aff958023239c6a063', dp: 18 },
] as const;

const BALANCE_OF = [
  {
    name: 'balanceOf',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: 'a', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
] as const;

const TRANSFER = parseAbiItem(
  'event Transfer(address indexed from, address indexed to, uint256 value)',
);

async function main(): Promise<void> {
  const cfg = loadConfig();
  const url = cfg.polygonRpcUrl;
  const client = createPublicClient({
    chain: polygon,
    transport: url.startsWith('ws') ? webSocket(url) : http(url),
  });

  const watch = new Map<string, string>();
  const keys = new Set<string>();
  const funders = new Set<string>();
  if (cfg.copyPrivateKey) keys.add(cfg.copyPrivateKey);
  if (cfg.copyFunder) funders.add(cfg.copyFunder.toLowerCase());
  for (const b of cfg.copyBots) {
    if (b.privateKey) keys.add(b.privateKey);
    if (b.funder) funders.add(b.funder.toLowerCase());
  }
  for (const raw of keys) {
    const key = raw.startsWith('0x') ? raw : `0x${raw}`;
    try {
      watch.set(privateKeyToAccount(key as `0x${string}`).address.toLowerCase(), 'signer EOA');
    } catch {
      console.log('a COPY_*_PRIVATE_KEY did not parse — skipping that signer');
    }
  }
  for (const f of funders) watch.set(f, 'funder proxy');

  // Extra addresses on the command line, so the deposit address the Polymarket
  // app shows can be checked against the configured funder side by side.
  for (const a of argv.filter((x) => /^0x[0-9a-fA-F]{40}$/.test(x))) {
    const lower = a.toLowerCase();
    if (!watch.has(lower)) watch.set(lower, 'given address');
  }

  if (watch.size === 0) {
    console.log('Neither COPY_PRIVATE_KEY / COPY_FUNDER nor any per-bot credentials are set — nothing to trace.');
    return;
  }

  console.log('\n═══ DEPOSIT TRACE ═══════════════════════════════════════════════\n');

  // ── balances now ───────────────────────────────────────────────────
  console.log('BALANCES');
  for (const [address, role] of watch) {
    const pol = await client.getBalance({ address: address as `0x${string}` });
    const nonce = await client.getTransactionCount({ address: address as `0x${string}` });
    const parts: string[] = [];
    for (const t of TOKENS) {
      const raw = (await client.readContract({
        address: t.address as `0x${string}`,
        abi: BALANCE_OF,
        functionName: 'balanceOf',
        args: [address as `0x${string}`],
      })) as bigint;
      const bal = Number(formatUnits(raw, t.dp));
      if (bal > 0) parts.push(`${t.name} ${bal.toFixed(2)}`);
    }
    console.log(`  ${role.padEnd(13)} ${address}`);
    console.log(
      `    ${parts.length > 0 ? `💰 ${parts.join(' · ')}` : 'no stablecoin balance'}` +
        ` · POL ${Number(formatEther(pol)).toFixed(4)} · ${nonce} tx sent`,
    );
  }

  // ── recent transfers involving either address ──────────────────────
  const head = await client.getBlockNumber();
  const { from, blockSeconds } = await blocksBack(client, head, HOURS);
  const since = formatDateTime(Date.now() - HOURS * 3_600_000);
  console.log(
    `\nTRANSFERS — since ${since} · ${HOURS}h ` +
      `(blocks ${from} → ${head}, measured ${blockSeconds.toFixed(2)}s/block)`,
  );

  const addresses = [...watch.keys()] as `0x${string}`[];
  let found = 0;

  for (const t of TOKENS) {
    for (const direction of ['to', 'from'] as const) {
      for (let start = from; start <= head; start += BigInt(CHUNK)) {
        const end = start + BigInt(CHUNK) - 1n > head ? head : start + BigInt(CHUNK) - 1n;
        let logs: Awaited<ReturnType<typeof client.getLogs>> = [];
        try {
          logs = await client.getLogs({
            address: t.address as `0x${string}`,
            event: TRANSFER,
            args: { [direction]: addresses } as never,
            fromBlock: start,
            toBlock: end,
          });
        } catch {
          // A provider that refuses this range simply contributes nothing.
          continue;
        }
        for (const entry of logs) {
          // The widened `logs` type above drops the decoded args, so they are
          // read back explicitly rather than by narrowing the whole array.
          const args = (entry as { args?: { from?: string; to?: string; value?: bigint } }).args ?? {};
          const amount = Number(formatUnits(args.value ?? 0n, t.dp));
          const who = direction === 'to' ? args.to : args.from;
          const role = watch.get((who ?? '').toLowerCase()) ?? '?';
          const other = direction === 'to' ? args.from : args.to;
          found++;
          console.log(
            `  ${direction === 'to' ? '⬅ IN ' : '➡ OUT'} ${t.name.padEnd(7)}${amount.toFixed(2).padStart(12)}  ` +
              `${role.padEnd(13)} ${direction === 'to' ? 'from' : 'to'} ${other}`,
          );
          console.log(`         block ${entry.blockNumber}  tx ${entry.transactionHash}`);
        }
      }
    }
  }

  if (found === 0) {
    console.log('  none — neither address has sent or received a stablecoin in this window.');
    console.log('\n  That means the deposit did NOT reach either of these addresses. The usual causes:');
    console.log('   • it went to the Polymarket proxy shown in the app under Deposit, which is a');
    console.log('     DIFFERENT address from COPY_FUNDER — check them against each other;');
    console.log('   • it was sent on a different chain (Ethereum, Base, Arbitrum), not Polygon;');
    console.log('   • it is still in transit from an exchange, which can take a while to release.');
  }
  console.log('');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
