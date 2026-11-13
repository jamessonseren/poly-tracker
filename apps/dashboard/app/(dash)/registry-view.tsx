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
export function Bar({ gaps }: { gaps: string[] }) {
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
  label,
  paused,
  weak,
}: {
  bot: number;
  wallet: string;
  label: string;
  paused: boolean;
  weak: boolean;
}) {
  const name = label || wallet;
  if (!paused) {
    return (
      <CommandButton
        label="Pause"
        tone="warn"
        body={{ kind: 'live_pause', bot, wallet }}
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
      body={{ kind: 'live_resume', bot, wallet }}
      confirm={`Resume ${name} with real money? You confirm it in Telegram.`}
      queued="confirm it in your Telegram DM"
    />
  );
}
