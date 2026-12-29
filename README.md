# endfield-auto

Automated Endfield daily check-ins with startup catch-up, password-free session renewal, optional Discord/Telegram commands, and redeem-code watch.

## Setup

Use Docker Compose, or Node.js 22+ and npm for a local run.

1. Copy `.env.example` to `.env`.
2. Sign in on the [official check-in page](https://game.skport.com/endfield/sign-in) and [capture your account token and game-role headers](docs/configuration.md#profiles-and-login).
3. Create `.data/profiles.json` with the account token in its profile:

```json
{
  "profiles": [
    {
      "id": "main",
      "accountName": "MyAccount",
      "accountToken": "<account token>",
      "skGameRole": "<sk-game-role header>",
      "platform": "3",
      "vName": "1.0.0"
    }
  ]
}
```

Use the header values from your own request. The service obtains and saves `cred` and `signToken` automatically. For multiple accounts, add a profile with its own `accountToken`, game role, and unique `id`. See the [profile reference](docs/configuration.md#profiles-and-login) for credential-only setup.

Start with Docker Compose:

```sh
docker compose up -d --build
```

Or run locally:

```sh
npm install
npm run build
npm start
```

After changing `.env` or profiles, recreate the container with the Compose command above, or restart the local process.

## Daily operation

- Check-ins run at 02:00 in `TZ` (default `Asia/Shanghai`). Startup catches up profiles without a recorded success for the current game day. Game days always use `Asia/Shanghai`.
- Signing tokens refresh on startup and every six hours. Expired login sessions renew using the configured account token, with bounded retries.
- Optional Discord and Telegram commands: `/checkin`, `/status`, plus `/codes` and `/codescheck` when code watch is enabled. Scheduled/startup runs send notifications; manual check-ins reply to the command.
- Redeem-code watch is off by default. Set `CODE_WATCH_ENABLED=true` to check Gachafeed RSS every 15 minutes and Endfield Tools, Game8, and Pocket Tactics every 45 minutes. Use `/codes` to see active, unverified, and expired codes. [See polling and upgrade details](docs/configuration.md#redeem-code-watch).

See [configuration and troubleshooting](docs/configuration.md) for schedules, integrations, login recovery, and all environment settings. Defaults are also listed in [.env.example](.env.example).

## Data and development

Keep `DATA_PATH` (default `.data`) on persistent storage. It contains profiles, attendance state, tracked codes, and logs. Docker Compose mounts it automatically. Operational logs are in `.data/logs/summary.log` and `.data/logs/detail.log`.

Run the authentication, recovery, and code watch tests with `npm test`. Tests use synthetic credentials and mocked HTTP responses. Source code separates core services in `src/core`, external adapters in `src/integrations`, and application wiring in `src/app`.

No password is required. Account tokens and derived credentials are sensitive: keep `.env`, profiles, logs, and browser captures private and out of Git. Account tokens can expire or be revoked; [reconnect](docs/configuration.md#login-recovery) when needed.

## Credits

Thanks to [cptmacp](https://gist.github.com/cptmacp/70f66f2a4fb9d5fa708d33fbcc8e265a) for core reverse-engineering and [torikushiii](https://github.com/torikushiii/hoyolab-auto) for project inspiration.
