# Move VPS — guide for Cursor agent (new host)

Audience: a Cursor agent on the **new** VPS. Goal: restore **full current state** (no missing paper/live history from the archive), keep the **old host’s live trading alone** for now, and on this host run **only new live slot 101** (new private key, **no polynode**). Dashboard stays on **localhost**.

Related: [`BACKUP.md`](./BACKUP.md) (what the archive contains and day-to-day backup).

---

## What “full backup” means

One encrypted archive `poly-backup-<yyyy-mm-dd>_<hhmm>.7z` (UTC), made by:

```bash
cd apps/bot && npx tsx src/scripts/backup.ts
```

| In the archive | Purpose |
|---|---|
| `poly-bot.db` | Full bot SQLite: paper books, live fills, registry, queue, decisions, caches that matter |
| `dashboard-core.json` | Dashboard logins, alert sign-ups, command history |
| `env/bot.env`, `env/dashboard.env` | Secrets and config |
| `reviews/` | `docs/reviews` |
| `manifest.json`, `BACKUP.md` | Provenance + restore notes |

**Not** in the archive (rebuild on this host): `node_modules`, `dist`, logs, `.analyze-cache`, most dashboard trade tables (bot **resyncs** after restore).

Password: `BACKUP_PASSWORD` (also inside `env/bot.env` once decrypted). Keep a copy outside the archive.

Local path on the old Windows host defaults to `…/poly-tracker-backups/`. Same archive is uploaded to the private GitHub repo’s **Releases** when `BACKUP_GITHUB_*` is set.

---

## Hard rules on this new host

1. **Do not** start live trading with the **old** funder private keys while the old VPS still runs those wallets.
2. **Do not** set `POLYNODE_API_KEY` here (no second polynode socket). Chain / Alchemy only.
3. **Do not** point this bot at the old host’s public dashboard. Use localhost only.
4. Restored live slots **100** (and any other existing live slots): leave **trading stopped** (`COPY<N>_ENABLED=false`). History stays in the DB; settlements/accounting can continue as the code allows, but **no new copies** from those keys.
5. Only **slot 101** is the new live portfolio on this host (new key + new funder).

---

## Step 0 — Prerequisites

- Node **≥ 20.11**, git, pm2 (`npm i -g pm2`)
- `p7zip` / `7z` to unpack the archive (or use the `7zip-bin` path after `npm install`)
- Outbound HTTPS: RPC/Alchemy, Polymarket, Telegram, GitHub (optional backup upload)
- Dashboard port **3500** on localhost is enough

---

## Step 1 — Code

```bash
git clone <repo-url> poly-tracker
cd poly-tracker
git checkout main
git pull
npm install
npm run build
npm run dash:build
```

---

## Step 2 — Obtain and unpack the latest backup

Prefer the archive named in the move message, or the newest `poly-backup-*.7z` from:

- copied `poly-tracker-backups/` folder, or
- private GitHub release asset on `BACKUP_GITHUB_REPO`

```bash
mkdir -p /path/to/restore-staging
cd /path/to/restore-staging
7z x /path/to/poly-backup-YYYY-MM-DD_HHMM.7z
# enter BACKUP_PASSWORD
```

Confirm: `poly-bot.db`, `dashboard-core.json`, `env/bot.env`, `env/dashboard.env`, `reviews/`.

---

## Step 3 — Restore bot database (full history)

Bot schema is **not** applied by a separate SQL dump. `apps/bot/src/store.ts` runs `CREATE TABLE IF NOT EXISTS` + migrations when the process opens the DB. Restoring the file is enough; on first start the store opens that file and migrates forward if needed.

```bash
mkdir -p apps/bot/data
# If anything exists, move it aside (including -wal / -shm)
# Then:
cp /path/to/restore-staging/poly-bot.db apps/bot/data/poly-bot.db
# Ensure NO poly-bot.db-wal or poly-bot.db-shm next to it
```

Leaving an old WAL beside a restored DB can corrupt history — never do that.

---

## Step 4 — Env files, then edit for this host

```bash
cp /path/to/restore-staging/env/bot.env apps/bot/.env
cp /path/to/restore-staging/env/dashboard.env apps/dashboard/.env
cp -n /path/to/restore-staging/reviews/* docs/reviews/ 2>/dev/null || true
```

### Required edits in `apps/bot/.env`

| Setting | Value on new VPS |
|---|---|
| `DASHBOARD_URL` | `http://127.0.0.1:3500` |
| `BACKUP_DIR` | A path that exists on **this** OS (not `D:\…`) |
| `POLYNODE_API_KEY` | **empty / unset** |
| `POLYNODE_MODE` | ignore while key unset |
| Existing live slots (e.g. `COPY100_*`) | Keep history; set `COPY100_ENABLED=false` (and any other old live slots). Do **not** trade with those private keys here. |
| **`COPY101_*`** | New live slot only — see below |

Alchemy: reuse existing `POLYGON_RPC_URL*` if CU allows; otherwise new Alchemy apps and update URLs.

### Slot 101 (only new live portfolio)

Live block is slots **100–110**. Add a `COPY101_*` shell (limits + credentials; mirror `COPY100_*` / `.env.example`), with:

- `COPY101_PAPER=false`
- `COPY101_ENABLED=true` when funded
- **New** `COPY101_PRIVATE_KEY` and `COPY101_FUNDER` (never the old slot 100 key)
- `COPY101_WALLETS=` (empty is fine — the key must exist so the slot loads)
- **Targets in the DB**, not `.env`: table `live_targets` (bot=101), laid on at boot by `applyLiveOverlay`. Add/change via dashboard Pipeline (`live_set` → Telegram Confirm). Do not put `COPY101_TARGET_*` lists in `.env` on this host.
- No polynode (global key already empty)

Paper bots (1–99, 1000+, etc.): leave as in the backup so books continue; they are safe. Optional: lower RPC load later.

### `apps/dashboard/.env`

- Keep `DATABASE_URL=pglite:./data/dashboard` (or equivalent local path)
- Same `DASHBOARD_SECRET` as bot (from backup) so ingest works
- For restore only, temporarily add `BACKUP_RESTORE_OPEN=1`

### Config check

```bash
cd apps/bot
npx tsx -e "import('./src/config.ts').then(m => m.loadConfig())"
```

---

## Step 5 — Dashboard store: create tables, then load core backup

Dashboard uses **PGlite**. On first start, `ensureSchema` / `ensureAuthSchema` / `ensureCommandsSchema` run `CREATE TABLE IF NOT EXISTS` for:

- `bot_state`, `bot_daily`, `trades`, `decisions`, `meta`, `push_subscriptions`
- `auth_users`, `auth_otps`
- `commands`
- `reviews` (when that module loads)

Trade history is **not** bulk-loaded from the `.7z`. After the bot starts, ingest **resyncs** trades from `poly-bot.db`.

```bash
# Empty store: move aside apps/dashboard/data/dashboard if present
# Ensure BACKUP_RESTORE_OPEN=1 in apps/dashboard/.env

# From repo root:
npx pm2 start ecosystem.config.cjs --only poly-dashboard
# or restart with --update-env if already defined

cd apps/bot
npx tsx src/scripts/backup.ts restore-dashboard /path/to/restore-staging/dashboard-core.json
```

Then **remove** `BACKUP_RESTORE_OPEN` from `apps/dashboard/.env` and:

```bash
npx pm2 restart poly-dashboard --update-env
```

Never open `apps/dashboard/data/dashboard` from a second process while `poly-dashboard` is running.

---

## Step 6 — Start bot (slot 101 live only; old live disabled)

```bash
# repo root
npx pm2 start ecosystem.config.cjs
npx pm2 save
npx pm2 startup
```

Processes: `poly-bot`, `poly-dashboard`, `poly-review`, `poly-backup`.

Verify:

```bash
npx pm2 status
npx pm2 logs poly-bot --lines 120
```

Expect: config OK, paper bots up, **slot 101** live if funded, **no** polynode watcher, slot 100 (etc.) not placing new copies, dashboard at `http://127.0.0.1:3500`. Trade list backfills over pushes.

---

## Step 7 — Make backups on this host too

After the host is healthy:

```bash
cd apps/bot && npx tsx src/scripts/backup.ts
```

Confirm a new `.7z` under `BACKUP_DIR` (and GitHub release if configured). Daily job: pm2 `poly-backup` in `ecosystem.config.cjs`.

---

## Later cutover (not this step)

When moving **all** real live portfolios off the old VPS:

1. Stop old `poly-bot`
2. Fresh `backup.ts` on old
3. Restore that archive here (replace DB again)
4. Re-enable real live slots / keys as the user directs
5. Never run the same live keys on both hosts

Until then, old VPS remains source of truth for those live wallets.

---

## Agent checklist (copy/paste)

- [ ] `git pull` + `npm install` + build bot + dashboard  
- [ ] Unpack latest `poly-backup-*.7z` with password  
- [ ] Install `poly-bot.db` with no `-wal`/`-shm`  
- [ ] Restore both `.env` files; fix `DASHBOARD_URL`, `BACKUP_DIR`  
- [ ] Unset `POLYNODE_API_KEY`  
- [ ] Old live slots `ENABLED=false`  
- [ ] Configure **new** `COPY101_*` only  
- [ ] `loadConfig()` succeeds  
- [ ] Dashboard up with `BACKUP_RESTORE_OPEN=1` → `restore-dashboard` → remove flag  
- [ ] `pm2 start ecosystem.config.cjs` + save  
- [ ] Logs OK; localhost dashboard; one manual backup  

---

## Do not

| Action | Why |
|---|---|
| Use old live private keys for trading here while old VPS is live | Double orders |
| Enable polynode here during parallel run | Second socket |
| Share `DASHBOARD_URL` with the old host | Conflicting ingest |
| Commit `.env` or the `.7z` to git | Secrets |
| Open dashboard PGlite from scripts while pm2 dashboard runs | Store corruption |
| Merge two `poly-bot.db` files by hand | Use one archive restore |
