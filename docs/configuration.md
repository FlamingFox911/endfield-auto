# Configuration reference

Start with the [README](../README.md). Application settings come from `.env` or environment variables; account credentials belong in `profiles.json`. Restart the local process or recreate the container after changes. Unconfigured integrations stay disabled.

## Profiles and login

Profiles live in `DATA_PATH/profiles.json` unless `PROFILE_PATH` overrides it. Each entry selects one Endfield role.

To capture values, sign in on the [official check-in page](https://game.skport.com/endfield/sign-in) and open browser DevTools:

1. In Network, inspect a request to `https://zonai.skport.com/web/v1/game/endfield/attendance`. Copy the `sk-game-role`, `platform`, and `vName` headers into the matching profile fields.
2. Find `POST https://as.gryphline.com/user/oauth2/v2/grant` with `type: 0`. Copy the request body's `token` into the matching profile's `accountToken` field. The `ACCOUNT_TOKEN` cookie value is also accepted, including its URL-encoded form.
3. Remove any `signSecret` override. Restart/recreate the service.

The account token is different from `cred` and `SK_TOKEN_CACHE_KEY`. Each profile stores its own `accountToken` alongside its derived credentials. Add an entry with a unique `id` and matching game role for each account. Profiles for different roles on the same account may use the same token.

To migrate an older setup, replace `accountTokenEnv` with `accountToken` containing the actual value, remove the old account-token variable from `.env`, and restart/recreate the service.

| Profile field | Purpose |
| --- | --- |
| `id` | Stable, unique profile identifier. |
| `accountName` | Optional display label. |
| `skGameRole` | Required `sk-game-role` request header. |
| `platform`, `vName` | Required request headers; commonly `3` and `1.0.0`. |
| `accountToken` | Optional account token enabling session renewal. |
| `cred` | SKPORT login credential; may be omitted with `accountToken`. |
| `signToken` | Signing token; obtained on startup or renewed automatically. |
| `deviceId` | Optional device identifier from `#eventLogDeviceId` / `#deviceIDS` in browser storage. |
| `signSecret` | Optional fixed signing override; incompatible with account-token renewal. |

Credential-only profiles remain supported: omit `accountToken`, copy the attendance request's `cred` header, and optionally copy `SK_TOKEN_CACHE_KEY` from storage for `game.skport.com` into `signToken`. Signing uses `signSecret` when set, otherwise `signToken`; timestamps and signatures are generated automatically. An expired login then requires manually replacing credentials and restarting.

### Login recovery

Signing tokens refresh on startup and on `TOKEN_REFRESH_CRON`. A rejected login triggers account-token exchange for an OAuth code, then a fresh `cred`/signing-token pair. Before saving, the service verifies ownership of the configured role. Saves are atomic; concurrent requests for the same profile share the refresh or renewal in progress.

Check-in and status requests retry after recovery, with at most one signing-refresh attempt and one session-renewal attempt per operation. Recovery failures retain the existing credentials and appear in operational logs.

| Log symptom | Action |
| --- | --- |
| `10000` / `Request exception` | Signing refresh should recover it; if failures persist, check signing inputs and network access. |
| `10002` / `User is not logged in` | Enable account-token renewal, or update credential-only profiles manually. |
| `Login session expired` | Set `accountToken` in the matching profile, or replace its credentials, then restart/recreate. |
| `Account authorization failed` | Check HTTP status/API code. If rejected or verification is required, sign in again, replace the account token, and restart/recreate. |
| `Account token does not own the configured Endfield role` | Match the token to the selected account/role. Existing credentials are preserved. |
| Request failed, timed out, or invalid response | Check connectivity and upstream availability; authentication requests use a timeout and redact response bodies. |

Account tokens can expire or be revoked. Reconnect through the official website when needed; no user password is stored or sent by this service.

## Storage, schedules, and logging

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATA_PATH` | `.data` | Persistent data directory. |
| `PROFILE_PATH` | `DATA_PATH/profiles.json` | Profile file override. |
| `TZ` | `Asia/Shanghai` | Timezone for cron schedules and Telegram display. Game-day tracking always uses `Asia/Shanghai`. |
| `CRON_SCHEDULE` | `0 2 * * *` | Daily attendance schedule. |
| `TOKEN_REFRESH_CRON` | `0 */6 * * *` | Signing-token refresh schedule. |
| `ENDFIELD_OAUTH_APP_CODE` | `6eb76d4e13aa36e6` | SKPORT OAuth application code. |
| `ENDFIELD_AUTH_TIMEOUT_MS` | `15000` | Timeout per authentication request; minimum `1000`. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error`. |
| `LOG_SUMMARY_PATH` | `DATA_PATH/logs/summary.log` | Operational summary log. |
| `LOG_DETAIL_PATH` | `DATA_PATH/logs/detail.log` | Structured detail log. |

`DATA_PATH` also contains `state.json` (last successful game day per profile), `codes.json` (codes and polling metadata), and `code-watch.lock` (polling lease). Store sensitive browser captures, HAR files, and saved site scripts under `DATA_PATH/test_data`. Keep the directory private and persistent; never commit it or `.env`.

The supplied Compose file mounts `./.data` at `/app/.data`. If changing `DATA_PATH` or file paths in Docker, update the volume mapping to keep those paths persistent. Leave log-path overrides empty to follow `DATA_PATH`.

## Discord

| Variable | Purpose |
| --- | --- |
| `DISCORD_BOT_TOKEN` | Enables bot commands and channel delivery. |
| `DISCORD_APP_ID`, `DISCORD_GUILD_ID` | Required for slash-command registration. |
| `DISCORD_CHANNEL_ID` | Target channel for bot notifications. |
| `DISCORD_WEBHOOK_URL` | Notifications via webhook; takes precedence over bot delivery. |

For webhook-only delivery, set `DISCORD_WEBHOOK_URL`. For commands and bot delivery, set the bot token, app ID, guild ID, and channel ID. Both modes may be configured together.

If commands are missing, check app/guild IDs and bot permissions. If notifications are missing, check the target channel and send permissions.

## Telegram

| Variable | Default | Purpose |
| --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | Unset | Enables the integration. |
| `TELEGRAM_CHAT_ID` | Unset | Notification destination and default command allowlist. |
| `TELEGRAM_ALLOWED_CHAT_IDS` | `TELEGRAM_CHAT_ID` | Comma-separated command allowlist override. |
| `TELEGRAM_THREAD_ID` | Unset | Optional forum topic ID for notifications. |
| `TELEGRAM_POLLING_ENABLED` | `true` | Receive bot commands. |
| `TELEGRAM_DISABLE_NOTIFICATION` | `false` | Disable automatic notification delivery. |

Set the bot token and chat ID for commands and notifications. For commands only, set the bot token and allowed chat IDs, plus `TELEGRAM_DISABLE_NOTIFICATION=true`. For notifications only, set the bot token and chat ID, plus `TELEGRAM_POLLING_ENABLED=false`.

If commands do not respond, start the bot, enable polling, and check the chat allowlist. For send failures, check chat/topic permissions and any `retry_after` rate-limit response. Telegram messages use compact chat formatting and times in `TZ`.

## Redeem-code watch

| Variable | Default | Purpose |
| --- | --- | --- |
| `CODE_WATCH_ENABLED` | `false` | Enable code tracking and commands. |
| `CODE_WATCH_MODE` | `active` | `active` polls sources; `passive` serves stored data only. |
| `CODE_WATCH_CRON` | `*/15 * * * *` | Check which sources are due on each quarter hour. |
| `CODE_WATCH_STARTUP_SCAN` | `true` | Scan at startup in active mode. |
| `CODE_WATCH_SOURCES` | `gachafeed,endfield_tools,game8,pocket_tactics` | Comma-separated source IDs. |
| `CODE_WATCH_HTTP_TIMEOUT_MS` | `10000` | Request timeout; minimum `1000`. |
| `CODE_WATCH_LEASE_SECONDS` | `120` | Polling lease duration; minimum `30`. |
| `CODE_WATCH_MAX_REQUESTS_PER_HOUR` | `12` | Per-source request budget; minimum `1`. |
| `CODE_WATCH_STALE_HOURS` | `72` | Hours before a source without a successful check stops confirming active codes. Minimum `1`. |

If upgrading, remove old `CODE_WATCH_CRON` and `CODE_WATCH_SOURCES` overrides or update both to the values above. Restart the process or recreate the container. The first active scan removes the false `ATTENTION` entry and preserves previous notification times. Sources refresh as their intervals allow.

| Source | Minimum interval | What it provides |
| --- | --- | --- |
| [Gachafeed](https://gachafeed.moe/endfield/codes.xml) (`gachafeed`) | 15 minutes | Endfield RSS identifiers and publication times. |
| [Endfield Tools](https://endfieldtools.dev/codes/) (`endfield_tools`) | 45 minutes | Open and expired listings, rewards and deadlines when available. |
| [Game8](https://game8.co/games/Arknights-Endfield/archives/571509) (`game8`) | 45 minutes | Copy fields in redemption tables and separate expiration records. |
| [Pocket Tactics](https://www.pockettactics.com/arknights-endfield/codes) (`pocket_tactics`) | 45 minutes | Active code list. |

Destructoid (`destructoid`) remains opt-in because it can return HTTP 403. Manual and scheduled scans share the same intervals, conditional requests, four-request hourly cap per source, and failure backoff. A lower configured budget takes precedence.

`/codes` shows up to ten previously announced codes, with active entries first and newer discoveries first within each group. The optional source filter selects codes seen by that source. Status considers evidence across sources.

- **Active** means a recently checked official or curated source lists the code, or two sources confirm it. Only active codes trigger a discovery alert, once per code. Redeem in the game to confirm eligibility.
- **Expired** means a source explicitly archived the code or its deadline passed. This takes priority over stale active listings. Matching Asia and Americas/Europe times give a single cutoff. For date-only deadlines the watcher waits until the day ends on the last server (UTC−5). Update-based notes are shown as text.
- **Unverified** means the code lacks current confirmation. A missing entry alone does not prove expiration. An unchanged HTTP response renews the freshness of the previous successful listing.

Run one active instance when sharing data across instances; keep others passive. If scans are idle, check mode, lease ownership, and throttling in the detail log. If no updates appear, check source connectivity and configured source IDs.

## Commands

Discord and Telegram share `/checkin`, `/status`, `/codes` (optional source filter), and `/codescheck`. Code commands require code watch to be enabled. Startup/scheduled runs send notifications when configured; manual runs reply directly without a second notification.
