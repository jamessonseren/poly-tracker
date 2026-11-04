# Backup and restore

Every day pm2 `poly-backup` runs `apps/bot/src/scripts/backup.ts`. It makes one archive with what this host cannot rebuild, encrypts it with a password, and keeps it for 7 days in two places:

- on this host, in `BACKUP_DIR` (default `D:\RJH\run\poly-tracker-backups`, outside the repo);
- in a **private** GitHub repo, as a release file (`BACKUP_GITHUB_REPO`; since 2026-11-04 this repo, `HappyRIO/poly-tracker`). The script refuses to upload to a public repo. Releases sit outside git history, so the code's history and clones do not grow; each backup's `poly-backup-…` tag goes with its release.

With the default `BACKUP_KEEP_DAYS=7` there is always a backup from yesterday, from 3 days ago and from 7 days ago. The newest one is never deleted.

## What is in an archive

`poly-backup-<yyyy-mm-dd>_<hhmm>.7z` (time in UTC), 7-Zip AES-256 with file names encrypted:

| File | What it is |
|---|---|
| `poly-bot.db` | The bot's whole database, copied online and checked: paper books, live fills, registry, every trade |
| `dashboard-core.json` | The dashboard's logins, alert sign-ups and command history |
| `env/bot.env`, `env/dashboard.env` | `apps/bot/.env` and `apps/dashboard/.env` - the private key, tokens and secrets |
| `reviews/` | `docs/reviews` |
| `manifest.json` | When it was made, the git commit, and anything that was left out |
| `BACKUP.md` | This file |

Left out on purpose: the rest of the dashboard's database (the bot sends it again), `apps/bot/.analyze-cache` (refilled from the API), logs, `node_modules`, build output.

## The password

`BACKUP_PASSWORD` in `apps/bot/.env`, at least 16 characters; a phrase of 4-5 random words is best. **Keep a copy in a password manager or on paper.** It is inside the archive's own `env/bot.env`, which only helps once the archive is open. Without it no backup can be opened, by anyone.

## Setting it up

1. Pick a private GitHub repo with at least one commit (a release needs a commit to point at, so an empty repo refuses it). This one is used.
2. Make a fine-grained token (GitHub → Settings → Developer settings → Fine-grained tokens): only that repo, permission **Contents: Read and write**.
3. In `apps/bot/.env`: `BACKUP_PASSWORD`, `BACKUP_GITHUB_REPO=<owner>/<repo>`, `BACKUP_GITHUB_TOKEN`.
4. Run one by hand: `cd apps/bot && npx tsx src/scripts/backup.ts`, then open the archive with 7-Zip to check the password.
5. Start the schedule: `npx pm2 start ecosystem.config.cjs --only poly-backup && npx pm2 save`.

## Restoring

Open the archive with 7-Zip (Windows) or `7z x poly-backup-....7z` and enter the password.

1. Stop everything: `npx pm2 stop poly-bot poly-dashboard`.
2. Move the old `apps/bot/data/poly-bot.db`, `-wal` and `-shm` aside, if they are there. Put `poly-bot.db` in their place. Do not leave an old `-wal` next to it: SQLite would replay it onto the restored file.
3. Copy `env/bot.env` to `apps/bot/.env` and `env/dashboard.env` to `apps/dashboard/.env`. Copy `reviews/` to `docs/reviews` if any are missing.
4. Check the bot's config loads: `cd apps/bot && npx tsx -e "import('./src/config.ts').then(m => m.loadConfig())"`.
5. Dashboard, on a new empty store:
   - move `apps/dashboard/data/dashboard` aside;
   - set `BACKUP_RESTORE_OPEN=1` in `apps/dashboard/.env` and start it (`npx pm2 restart poly-dashboard --update-env`);
   - load its tables: `cd apps/bot && npx tsx src/scripts/backup.ts restore-dashboard <path>/dashboard-core.json`. This also tells the bot to send the dashboard its whole trade history;
   - take `BACKUP_RESTORE_OPEN` out again and restart the dashboard.
6. Start the bot: `npx pm2 start poly-bot`. The dashboard fills in over the next pushes (400 old trades per push, one push every 2 minutes).

The backup is up to a day old. Trades made after it are still on Polymarket, but this database will not know about them.
