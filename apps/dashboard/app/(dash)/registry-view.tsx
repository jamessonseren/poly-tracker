import Link from 'next/link';
import { CommandButton } from './command-button';
import { money, type PaperRecord } from '@/lib/registry';

/* Small pieces of the registry shown on /pipeline and on a bot's own page. */

/** The paper twin's record in one line: closed trades, P&L, ROI, last 7 days. */
export function TwinRecord({ r }: { r: PaperRecord | null }) {
  if (!r) return <span className="faint">no paper twin</span>;
  const roi = r.staked > 0 ? `${((r.pnl / r.staked) * 100).toFixed(1)}%` : null;
  return (
    <div className="twin-stack">
      <Link href={`/bots/${r.bot}`}>{r.label}</Link>
      <span className="faint">
        {r.closed} closed · <span className={r.pnl >= 0 ? 'up' : 'down'}>{money(r.pnl)}</span>
        {roi ? ` · ${roi}` : ''}
      </span>
      <span className="faint">7d {money(r.recentPnl)}</span>
    </div>
  );
}

/** One pill per gap, stacked — keeps the live-targets table narrow enough to read without X-scroll. */
export function Bar({ gaps, clearedBy }: { gaps: string[]; clearedBy?: string | null }) {
  // A young twin cleared by the review's held-out week (since 2026-11-19), not yet by paper.
  if (gaps.length === 0 && clearedBy) {
    return (
      <span className="pill on" title={clearedBy}>
        clears on review grade
      </span>
    );
  }
  if (gaps.length === 0) return <span className="pill on">clears the bar</span>;
  return (
    <div className="bar-stack" title={gaps.join('\n')}>
      {gaps.map((g) => (
        <span key={g} className="pill paper">
          {g}
        </span>
      ))}
    </div>
  );
}

/**
 * Pause or resume one live target. Pause applies at once (it only cuts
 * exposure) and keeps the target's gates; resume adds real money back, so it
 * waits for an admin's Telegram confirmation - and is not offered on a session
 * still using the leaked default password.
 */
export function TargetPause({
  bot,
  wallet,
  category,
  label,
  paused,
  weak,
}: {
  bot: number;
  wallet: string;
  /** The portfolio's category: one wallet can be an esports and a sports target of the same bot. */
  category?: string | null;
  label: string;
  paused: boolean;
  weak: boolean;
}) {
  const name = `${label || wallet}${category ? ` (${category})` : ''}`;
  // Only a target with a category names one; a legacy target is the wallet's only one.
  const target = category ? { bot, wallet, category } : { bot, wallet };
  if (!paused) {
    return (
      <CommandButton
        label="Pause"
        tone="warn"
        body={{ kind: 'live_pause', ...target }}
        confirm={`Pause ${name}? No new buys from it; its gates and open positions are kept. Resuming needs a Telegram confirmation.`}
        queued="paused within seconds"
      />
    );
  }
  if (weak) return <span className="faint">paused · change the default password to resume</span>;
  return (
    <CommandButton
      label="Resume"
      tone="ok"
      body={{ kind: 'live_resume', ...target }}
      confirm={`Resume ${name} with real money? You confirm it in Telegram.`}
      queued="confirm it in your Telegram DM"
    />
  );
}
