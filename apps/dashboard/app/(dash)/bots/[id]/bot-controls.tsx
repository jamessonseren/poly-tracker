import Link from 'next/link';
import { cookies } from 'next/headers';
import { SESSION_COOKIE, mustChangePassword, readSessionToken } from '@/lib/auth';
import { twinScope } from '@/lib/category';
import { getCommands, pendingLive } from '@/lib/commands';
import { keyOf } from '@/lib/portfolio-key';
import { ago } from '@/lib/format';
import { botCategories, CONTROL_PILL, describeCommand, getRegistry } from '@/lib/registry';
import { CommandButton } from '../../command-button';
import { LiveTargetForm, ProposeAnyway } from '../../live-target-form';
import { MarketsForm } from '../../markets-form';
import { MaxPriceForm } from '../../max-price-form';
import { MarkBadge } from '../../portfolio-meta';
import { Bar, TargetPause, TwinRecord } from '../../registry-view';
import { PortfolioCat } from '../../slot-label';

/**
 * One bot's controls, on its own page - the same commands as /pipeline:
 * pause / resume (and retire, for an automatic bot) a paper bot; stop or
 * resume a live one, the resume waiting for an admin's Telegram confirmation;
 * and, for a paper bot no live bot follows yet, its record against the
 * promotion bar with "Propose for live" (folded under "Propose anyway" while
 * the twin is short of the bar). Paper bots also list their recent commands;
 * a live bot's applied live_set rows were noise on this page (2026-11-09).
 */
export async function BotControls({ bot }: { bot: { bot: number; label: string; paper: boolean; enabled: boolean } }) {
  const session = await readSessionToken((await cookies()).get(SESSION_COOKIE)?.value);
  const [reg, commands, weak] = await Promise.all([
    getRegistry().catch(() => null),
    getCommands(100).catch(() => []),
    session ? mustChangePassword(session.username).catch(() => false) : Promise.resolve(false),
  ]);
  // Live bots: no command log here — live_set / live_stop history belongs on Pipeline.
  const mine = bot.paper
    ? commands.filter((c) => Number(c.payload.bot) === bot.bot).slice(0, 5)
    : [];
  const auto = reg?.autoBots.find((b) => b.id === bot.bot);
  const liveView = reg?.live?.find((b) => b.bot === bot.bot);
  const candidate = reg?.candidates?.find((c) => c.bot === bot.bot);
  const liveBots = reg?.live ?? [];
  // Prefer a buying live bot over liveBots[0] (often a stopped slot 100).
  const liveInto = liveBots.find((b) => b.enabled) ?? liveBots[0];
  // The portfolio this paper bot would become: its own category (an S- bot is
  // its wallet's sports portfolio, even where the wallet's esports one is live).
  const candidateCat = candidate ? (candidate.category ?? twinScope(candidate.bot)) : '';
  const into = candidate
    ? liveBots.map((b) => ({
        bot: b.bot,
        label: b.label,
        sizeUsd: b.defaults.sizeUsd,
        sizeMode: b.defaults.sizeMode,
        exitMode: b.defaults.exitMode,
        botScope: botCategories(b),
        waiting: pendingLive(commands, b.bot, candidate.wallet, candidateCat || null),
      }))
    : undefined;
  // The registry's switch is fresher than the snapshot row for a live bot.
  const on = auto ? auto.status === 'active' : (liveView?.enabled ?? bot.enabled);

  let controls: React.ReactNode;
  if (!bot.paper) {
    controls = on ? (
      <CommandButton
        label="Stop live buying"
        tone="danger"
        body={{ kind: 'live_stop', bot: bot.bot }}
        confirm={`Stop ${bot.label} buying? Open positions are held; paper bots keep running.`}
        queued="live buying stops within seconds"
      />
    ) : weak ? (
      <span className="faint">stopped · change the default password (Account) to resume</span>
    ) : (
      <CommandButton
        label="Resume live buying"
        body={{ kind: 'live_resume', bot: bot.bot }}
        confirm={`Resume ${bot.label} with real money? An admin confirms it in Telegram.`}
        queued="confirm it in your Telegram DM"
      />
    );
  } else if (auto?.status === 'retired') {
    controls = <span className="faint">retired - kept for its history</span>;
  } else {
    controls = (
      <>
        {on ? (
          <CommandButton label="Pause" body={{ kind: 'set_status', bot: bot.bot, status: 'paused' }} />
        ) : (
          <CommandButton label="Resume" body={{ kind: 'set_status', bot: bot.bot, status: 'active' }} />
        )}
        {auto ? (
          <CommandButton
            label="Retire"
            tone="danger"
            body={{ kind: 'set_status', bot: bot.bot, status: 'retired' }}
            confirm={`Retire ${bot.label}? It stops for good and keeps its history; reinstating it is a manual decision.`}
          />
        ) : null}
        {auto ? <MaxPriceForm bot={bot.bot} own={auto.maxBuyPrice ?? null} shared={null} /> : null}
        {auto ? <MarketsForm bot={bot.bot} own={auto.markets ?? null} /> : null}
      </>
    );
  }

  return (
    <section className="card">
      <div className="card-head">
        <h2>Controls</h2>
        <span className="spacer" />
        <span className="stamp">
          {bot.paper ? 'applied by the bot within seconds' : 'stop applies at once · resume needs a Telegram confirmation'} ·{' '}
          <Link href="/pipeline">Pipeline</Link>
        </span>
      </div>
      <div className="controls" style={{ padding: '15px 17px' }}>
        <span className={`pill ${!bot.paper ? (on ? 'live' : 'off') : on ? 'on' : 'off'}`}>
          {!bot.paper ? (on ? 'buying' : 'stopped') : (auto?.status ?? (on ? 'on' : 'off'))}
        </span>
        {controls}
        {liveView ? <span className="faint">{liveView.targets.length} target(s) - change gates or remove on the Pipeline page</span> : null}
      </div>
      {liveView ? (
        // Each target paused or resumed on its own; the bot's switch above is all of them.
        <div className="scroll">
          <table>
            <tbody>
              {liveView.targets.map((t) => (
                <tr key={keyOf(t)}>
                  <td>
                    {t.mark != null ? (
                      <>
                        <MarkBadge mark={t.mark} />{' '}
                      </>
                    ) : null}
                    {t.label || '—'} <PortfolioCat category={t.category} />{' '}
                    <span className="faint mono">{t.wallet.slice(0, 6)}</span>
                  </td>
                  <td>
                    <span className={`pill ${t.paused ? 'paused' : 'copying'}`}>{t.paused ? 'paused' : 'copying'}</span>
                  </td>
                  <td>
                    <Bar gaps={t.gaps} clearedBy={t.clearedBy} />
                  </td>
                  <td>
                    <TargetPause
                      bot={bot.bot}
                      wallet={t.wallet}
                      category={t.category}
                      label={t.label}
                      paused={t.paused === true}
                      weak={weak}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {candidate && liveInto ? (
        <div className="controls" style={{ padding: '0 17px 15px' }}>
          <span>Paper record:</span>
          <TwinRecord r={candidate.twin} />
          <Bar gaps={candidate.gaps} clearedBy={candidate.clearedBy} />
          {weak ? (
            <span className="faint">change the default password to propose it for live</span>
          ) : candidate.gaps.length > 0 ? (
            <ProposeAnyway
              bot={liveInto.bot}
              wallet={candidate.wallet}
              label={candidate.label}
              min={candidate.minCopyUsd}
              slip={candidate.maxSlippageCents}
              size={liveInto.defaults.sizeUsd}
              scope={candidateCat}
              botScope={botCategories(liveInto)}
              waiting={pendingLive(commands, liveInto.bot, candidate.wallet, candidateCat || null)}
              into={into}
              action="Propose below the bar"
              belowBar={candidate.gaps}
              twinMarkets={candidate.markets ?? null}
              botMarkets={liveInto.defaults.markets}
              twinTiming={candidate.timing}
              botTiming={liveInto.defaults.timing}
              twinLeagues={candidate.leagues}
              botLeagues={liveInto.defaults.leagues}
            />
          ) : (
            <LiveTargetForm
              bot={liveInto.bot}
              wallet={candidate.wallet}
              label={candidate.label}
              min={candidate.minCopyUsd}
              slip={candidate.maxSlippageCents}
              size={liveInto.defaults.sizeUsd}
              scope={candidateCat}
              botScope={botCategories(liveInto)}
              waiting={pendingLive(commands, liveInto.bot, candidate.wallet, candidateCat || null)}
              into={into}
              action="Propose"
              belowBar={candidate.gaps}
              twinMarkets={candidate.markets ?? null}
              botMarkets={liveInto.defaults.markets}
              twinTiming={candidate.timing}
              botTiming={liveInto.defaults.timing}
              twinLeagues={candidate.leagues}
              botLeagues={liveInto.defaults.leagues}
            />
          )}
        </div>
      ) : null}
      {mine.length > 0 ? (
        <div className="scroll">
          <table>
            <tbody>
              {mine.map((c) => (
                <tr key={c.id}>
                  <td className="n">#{c.id}</td>
                  <td title={c.at}>{ago(c.at)}</td>
                  <td className="mono">{describeCommand(c)}</td>
                  <td>
                    <span className={`pill ${CONTROL_PILL[c.status] ?? 'off'}`}>{c.status}</span>
                  </td>
                  <td>{c.result}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
