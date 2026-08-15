import type { ModuleState } from '../commands.js';
import type { Config } from '../config.js';
import { EsportsClassifier } from '../esports.js';
import { escapeHtml, shortAddress, walletLabel } from '../format.js';
import { logger } from '../logger.js';
import { fetchMarketByTokenId, fetchResolution } from '../polymarket.js';
import type { Store } from '../store.js';
import type { TelegramNotifier } from '../telegram.js';
import type { RawTrade } from '../types.js';
import { OrderPlacer } from './clob.js';
import { Copier, type CopyDecision, type MarketMeta } from './copier.js';
import { type LedgerSnapshot, PaperLedger } from './ledger.js';
import { TradeLog } from './tradelog.js';
import { type CopySignal, OnChainWatcher } from './onchain.js';

const log = logger('copy');

/** How often an idle run records a mark-to-market line. */
const MARK_INTERVAL_MS = 60 * 60_000;

/**
 * Owns the copy module: the chain watcher, the decision engine, and reporting.
 *
 * Kept separate from the alert tracker so either can be switched off without
 * touching the other - they share only the database and the Telegram queue.
 */
export class CopyRunner {
  private readonly watcher: OnChainWatcher;
  private readonly copier: Copier;
  private readonly placer: OrderPlacer | null;
  private readonly classifier: EsportsClassifier;
  private readonly ledger: PaperLedger;
  private readonly tradeLog: TradeLog;
  /** tokenId -> market, so repeated signals on one market cost no lookups. */
  private readonly marketCache = new Map<string, MarketMeta | null>();
  private queue: Promise<void> = Promise.resolve();
  private lastMarkAt = 0;

  constructor(
    private readonly cfg: Config,
    private readonly store: Store,
    private readonly notifier: TelegramNotifier,
    private readonly modules: ModuleState,
  ) {
    this.classifier = new EsportsClassifier(cfg, store);

    this.placer =
      cfg.copyPaper || !cfg.copyPrivateKey || !cfg.copyFunder
        ? null
        : new OrderPlacer(cfg.copyPrivateKey, cfg.copyFunder, cfg.copySignatureType);

    this.ledger = new PaperLedger(store, cfg.paperStartBalance, cfg.copyPaper);
    this.tradeLog = new TradeLog(cfg.logDir, cfg.copyPaper);

    this.copier = new Copier(
      cfg,
      store,
      this.ledger,
      (tokenId: string) => this.resolveMarket(tokenId),
      async (tokenId: string, usd: number, maxPrice: number) => {
        if (!this.placer) return { ok: false, detail: 'live trading not configured (missing key or funder)' };
        return this.placer.buy(tokenId, usd, maxPrice);
      },
      async (tokenId: string, shares: number, minPrice: number) => {
        if (!this.placer) return { ok: false, detail: 'live trading not configured (missing key or funder)' };
        return this.placer.sell(tokenId, shares, minPrice);
      },
    );

    this.watcher = new OnChainWatcher(cfg.polygonRpcUrl, cfg.copyWallets, (signal) => this.enqueue(signal));
  }

  start(): void {
    if (this.cfg.copyWallets.length === 0) {
      log.warn('COPY_WALLETS is empty - copy module has nothing to watch');
      return;
    }
    if (!this.cfg.copyPaper && !this.placer) {
      log.error('COPY_PAPER=false but COPY_PRIVATE_KEY/COPY_FUNDER are missing - refusing to start live');
      return;
    }
    this.watcher.start();
    log.info(
      `copy module started · ${this.cfg.copyPaper ? 'PAPER' : 'LIVE'} · $${this.cfg.copySizeUsd}/entry · ` +
        `max slip ${this.cfg.copyMaxSlippageCents}¢`,
    );
  }

  stop(): void {
    this.watcher.stop();
    log.info('copy module stopped');
  }

  /**
   * Serialise handling so the open-position and daily-spend gates see each
   * other's writes. A sweep across many maker orders arrives as a burst of
   * logs in one block; processing those concurrently would let several slip
   * past the same limit.
   */
  private enqueue(signal: CopySignal): void {
    this.queue = this.queue.then(() => this.handle(signal)).catch((err) => log.error('copy handler failed', err));
  }

  private async handle(signal: CopySignal): Promise<void> {
    if (!this.modules.copy) return;

    const decision = await this.copier.handle(signal);
    const label = walletLabel(signal.wallet, this.cfg);
    const market = await this.resolveMarket(signal.tokenId);

    if (decision.action === 'skipped') {
      log.info(`skip ${label} ${signal.side} @ ${(signal.price * 100).toFixed(1)}¢ — ${decision.reason}`);
      // Skips are logged without a balance line: nothing moved, and the reason
      // is the whole point of recording them.
      this.tradeLog.write({
        action: 'SKIP',
        outcome: market?.outcome ?? '?',
        market: market?.title ?? signal.tokenId.slice(0, 20),
        price: decision.fillPrice,
        sourcePrice: signal.price,
        sourceWallet: signal.wallet,
        detail: decision.reason,
      });
      return;
    }

    log.info(
      `${decision.action.toUpperCase()} ${label} ${signal.side} · $${decision.usd?.toFixed(2) ?? '0'} · ` +
        `${decision.reason} · ${decision.latencyMs}ms after block`,
    );

    const snapshot = await this.ledger.snapshot();
    this.tradeLog.write(
      {
        action: decision.action === 'failed' ? 'FAIL' : signal.side === 'SELL' ? 'SELL' : 'BUY',
        outcome: market?.outcome ?? '?',
        market: market?.title ?? '',
        price: decision.fillPrice,
        shares: decision.shares,
        usd: decision.usd,
        sourcePrice: signal.price,
        sourceWallet: signal.wallet,
        detail: `${walletLabel(signal.wallet, this.cfg)} · ${decision.latencyMs}ms · ${decision.reason}`,
      },
      decision.action === 'failed' ? undefined : snapshot,
    );

    await this.notifier.send(this.render(decision, snapshot));
  }

  /** Current bankroll state, for /status and the periodic mark. */
  async snapshot(): Promise<LedgerSnapshot> {
    return this.ledger.snapshot();
  }

  /**
   * Periodic upkeep: book any positions whose markets have resolved, then mark
   * the rest to market.
   *
   * Without settlement a finished position sits at whatever the last bid was
   * forever, so the run never produces a final answer - which is the only
   * number a paper test exists to produce.
   */
  async maintain(): Promise<void> {
    if (this.cfg.copyWallets.length === 0) return;

    const settled = await this.settleResolved();

    // Hourly, or whenever something actually settled.
    const dueForMark = Date.now() - this.lastMarkAt >= MARK_INTERVAL_MS;
    if (settled > 0 || dueForMark) {
      this.lastMarkAt = Date.now();
      this.tradeLog.writeSnapshot(await this.ledger.snapshot(), settled > 0 ? `${settled} settled` : 'mark-to-market');
    }
  }

  /**
   * Virtual redemption: close out positions whose markets have resolved.
   *
   * A winning outcome pays $1.00 a share and a losing one $0.00, so this is a
   * sale at the settlement price, booked through the same credit path as an
   * ordinary exit to keep realised P&L in one place.
   *
   * Deliberately independent of COPY_EXIT_MODE. Under `manual` the bot never
   * sells, so redemption is the ONLY way a position is ever closed - without
   * it a manual-mode paper run would hold every position forever, slowly fill
   * COPY_MAX_OPEN_POSITIONS, and never report a result.
   */
  private async settleResolved(): Promise<number> {
    const open = this.store.openPositions(this.cfg.copyPaper);
    let settled = 0;

    for (const pos of open) {
      let resolution = null;
      try {
        resolution = await fetchResolution(pos.tokenId);
      } catch (err) {
        log.debug(`resolution check failed for ${pos.outcome}`, err);
      }
      if (!resolution) continue;

      const proceeds = pos.shares * resolution.price;
      const pnl = proceeds - pos.cost;
      const won = resolution.price >= 0.99;
      const verdict = won ? 'WON' : resolution.price <= 0.01 ? 'LOST' : `SPLIT ${(resolution.price * 100).toFixed(0)}¢`;

      this.ledger.credit(proceeds, pos.cost);
      this.store.recordCopy({
        tokenId: pos.tokenId,
        conditionId: '',
        outcome: pos.outcome,
        title: resolution.question,
        eventSlug: '',
        sourceWallet: 'resolution',
        side: 'SELL',
        sourcePrice: resolution.price,
        fillPrice: resolution.price,
        usd: proceeds,
        shares: pos.shares,
        paper: this.cfg.copyPaper,
        status: 'filled',
        detail: `settled ${verdict}`,
      });
      settled++;

      const snap = await this.ledger.snapshot();
      this.tradeLog.write(
        {
          action: 'REDEEM',
          outcome: pos.outcome,
          market: resolution.question,
          price: resolution.price,
          shares: pos.shares,
          usd: proceeds,
          detail: `${verdict} · ${pnl >= 0 ? '+' : '-'}$${Math.abs(pnl).toFixed(2)}`,
        },
        snap,
      );

      log.info(`settled ${verdict}: ${pos.outcome} · ${pnl >= 0 ? '+' : '-'}$${Math.abs(pnl).toFixed(2)}`);
      await this.notifier.send(this.renderSettlement(pos, resolution.price, pnl, verdict, snap));
    }

    return settled;
  }

  private renderSettlement(
    pos: { outcome: string; shares: number; cost: number },
    price: number,
    pnl: number,
    verdict: string,
    snap: LedgerSnapshot,
  ): string {
    const money = (v: number) => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;
    const icon = pnl >= 0 ? '🏆' : '💀';
    return [
      `${icon} <b>MARKET RESOLVED — ${escapeHtml(verdict)}</b>${this.cfg.copyPaper ? ' <i>(paper)</i>' : ''}`,
      '',
      `<b>Outcome:</b> ${escapeHtml(pos.outcome)}`,
      `<b>Settled at:</b> ${(price * 100).toFixed(0)}¢ × ${pos.shares.toFixed(2)} sh = $${(price * pos.shares).toFixed(2)}`,
      `<b>Cost:</b> $${pos.cost.toFixed(2)}`,
      `<b>Result:</b> ${money(pnl)}`,
      '',
      '━━━━━━━━━━━━━━━━━━━━',
      `<b>${this.cfg.copyPaper ? 'Paper balance' : 'Balance'}:</b> $${snap.balance.toFixed(2)}`,
      `<b>Equity:</b> $${snap.equity.toFixed(2)} <i>(from $${snap.startBalance.toFixed(2)})</i>`,
      `<b>Realised:</b> ${money(snap.realized)} · <b>total P&amp;L:</b> ${money(snap.totalPnl)}`,
      ...(this.cfg.copyPaper
        ? []
        : ['', '<i>Winnings must still be claimed on Polymarket — settlement here is accounting only.</i>']),
    ].join('\n');
  }

  /** Resolve the market behind a token id, using the on-chain condition id. */
  private async resolveMarket(tokenId: string): Promise<MarketMeta | null> {
    const cached = this.marketCache.get(tokenId);
    if (cached !== undefined) return cached;

    let meta: MarketMeta | null = null;
    try {
      const market = await fetchMarketByTokenId(tokenId);
      if (market) {
        // Reuse the alert module's tag cache so the esports verdict is
        // identical across both modules.
        const info = await this.classifier.classify({
          conditionId: market.conditionId,
          eventSlug: market.eventSlug,
          title: market.question,
        } as RawTrade);
        meta = {
          conditionId: market.conditionId,
          outcome: market.outcome,
          title: market.question,
          eventSlug: info.slug || market.eventSlug,
          isEsports: info.isEsports,
        };
      }
    } catch (err) {
      log.warn(`market lookup failed for token ${tokenId.slice(0, 14)}…`, err);
    }

    this.marketCache.set(tokenId, meta);
    return meta;
  }

  private render(d: CopyDecision, snap?: LedgerSnapshot): string {
    const paper = this.cfg.copyPaper;
    const isExit = d.signal.side === 'SELL';
    const money = (v: number) => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;

    const head =
      d.action === 'failed'
        ? `⚠️ <b>COPY ${isExit ? 'EXIT ' : ''}FAILED</b>`
        : isExit
          ? paper
            ? '📝 <b>PAPER EXIT</b>'
            : '💰 <b>EXITED</b>'
          : paper
            ? '📝 <b>PAPER COPY</b>'
            : '🤖 <b>COPIED</b>';

    const slip = d.fillPrice !== undefined ? (d.fillPrice - d.signal.price) * 100 : 0;

    const lines = [
      head,
      '',
      `<b>Source:</b> ${escapeHtml(walletLabel(d.signal.wallet, this.cfg))} <code>${escapeHtml(shortAddress(d.signal.wallet))}</code>`,
      `<b>They ${isExit ? 'sold' : 'paid'}:</b> ${(d.signal.price * 100).toFixed(1)}¢ for ${d.signal.shares.toFixed(0)} sh ($${d.signal.usd.toFixed(0)})`,
      '',
      `<b>We ${paper ? 'would' : ''} ${isExit ? 'sold at' : 'paid'}:</b> ${((d.fillPrice ?? 0) * 100).toFixed(1)}¢`,
      `<b>Size:</b> ${isExit ? `${(d.shares ?? 0).toFixed(1)} sh → $${(d.usd ?? 0).toFixed(2)}` : `$${(d.usd ?? 0).toFixed(2)} · ${(d.shares ?? 0).toFixed(1)} sh`}`,
    ];

    if (isExit && d.realizedPnl !== undefined) {
      lines.push(`<b>Realised:</b> ${money(d.realizedPnl)}`);
    } else {
      lines.push(`<b>Slippage:</b> ${slip >= 0 ? '+' : ''}${slip.toFixed(1)}¢`);
    }
    lines.push(`<b>Detected:</b> ${d.latencyMs}ms after the block`);

    if (snap) {
      lines.push(
        '',
        '━━━━━━━━━━━━━━━━━━━━',
        `<b>${paper ? 'Paper balance' : 'Balance'}:</b> $${snap.balance.toFixed(2)}`,
        `<b>Equity:</b> $${snap.equity.toFixed(2)} <i>(from $${snap.startBalance.toFixed(2)})</i>`,
        `<b>P&amp;L:</b> ${money(snap.totalPnl)} · realised ${money(snap.realized)} · open ${money(snap.unrealized)}`,
        `<b>Open positions:</b> ${snap.openPositions}`,
      );
    }

    lines.push('', `<i>${escapeHtml(d.reason)}</i>`);
    return lines.join('\n');
  }
}
