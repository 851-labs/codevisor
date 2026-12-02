# @codevisor/cloud

The Codevisor Cloud instance: sign in once, see all your machines, and connect
to them from anywhere through an **end-to-end encrypted relay** — no VPN, no
port forwarding.

Codevisor Cloud is two services. This one, **cloud**, owns accounts, sign-in,
api keys, the plugin catalog and moderation, OAuth client secrets, the pages,
and everything else that reads or writes Postgres or calls another service's
API. [**realtime**](../realtime/README.md) moves bytes between a user's devices
and tracks who is online. Realtime never touches Postgres and cloud never holds
sockets: cloud signs connect tickets and internal tokens
(`@codevisor/cloud-realtime`), and calls realtime's internal API whenever a
device needs to hear about something.

Until the cutover both run in one Worker: `src/worker.ts` sends realtime's paths
to `@codevisor/realtime` in-process and everything else to `src/app.ts`, with
the same internal API between them that they use once deployed apart.

- **Auth**: [Better Auth](https://better-auth.com) on Postgres: Apple and GitHub OAuth for
  apps, RFC 8628 device flow for `codevisor auth login`, long-lived revocable
  api keys as machine credentials. `POST /api/realtime/tickets` turns either
  into a one-hour connect ticket for realtime; deleting a session (sign-out,
  revoke, password reset) tells realtime to drop that app at once.
- **Machines**: `/api/machines` and `/api/machine/*` authenticate here, then ask
  realtime, which owns the machine list, inbox registrations, role leases and
  credential coordination.
- **Relay protocol** — multiplexed channels (`@codevisor/api` cloud-protocol).
  Relay traffic is binary: each WebSocket message carries one or more
  envelopes (small JSON header + raw ciphertext payload — no base64, and
  senders coalesce bursts into one message). Channel payloads are sealed
  end-to-end between devices (`@codevisor/cloud-crypto`: X25519 +
  ChaCha20-Poly1305); the hub only ever sees ciphertext and envelope
  addressing. Even `channelType` is encrypted.
- **Pages** — three tiny server-rendered pages (`/`, `/login`, `/device`,
  `/auth/handoff`); everything else is native-app UI.
- **Plugin inboxes** — machines provision public webhook URLs
  (`POST /api/machine/inboxes`, served at `<HOOKS_BASE_URL>/i/:id`, normally
  `<PUBLIC_BASE_URL>/hooks`). Without `HOOKS_BASE_URL` inboxes are off:
  provisioning and deliveries answer 503.
  Each request is sealed to every subscribed device's public key and kept in
  that device's queue in realtime's `UserHub` until it acks (7-day TTL).
  Cloud authenticates the machine and passes these routes to realtime, which
  owns the inbox registry and serves the public URLs, so webhooks never reach
  cloud.
- **Plugin catalog** — `GET /v0/servers` (MCP Registry list format, optional
  `?search=`) and `GET /v0/servers/:name/versions/latest` serve the
  first-party `plugins/*/server.json` files (dev-only ones excluded) and
  `plugins/popular.json`, bundled at build time (`bun run build:catalog`), with age ratings from Postgres
  merged into `_meta["dev.codevisor/plugin"].ageRating`.
- **Managed OAuth clients** — for plugins whose MCP server has no dynamic
  client registration (GitHub, Slack), `GET /api/machine/oauth-clients/:name` hands
  a machine the client id, and `POST /api/machine/oauth-clients/:name/token`
  adds the client secret to its code exchange, so the secret never leaves
  Cloud. Unset (`MCP_GITHUB_CLIENT_ID`/`MCP_GITHUB_CLIENT_SECRET`) answers 503.
  Slack needs only `MCP_SLACK_CLIENT_ID`; `MCP_SLACK_CLIENT_SECRET` is sent
  when set.
  They stay on the loopback callback `http://127.0.0.1/v1/mcps/oauth/callback`
  (GitHub accepts any port) until the OAuth app also lists
  `<PUBLIC_BASE_URL>/oauth/callback` and the client is named in
  `MANAGED_OAUTH_CLOUD_CALLBACK` (comma-separated, for example `github,slack`).
- **OAuth relay** — a signed-in machine registers each sign-in with
  `POST /api/machine/oauth-flows` (`flowId` is the base64url SHA-256 of the
  OAuth `state`; optional `redirectUris` names a client's fixed redirects, and
  only one of this Cloud's callbacks is accepted). The provider sends the
  browser to `GET /oauth/callback` (or the older `/oauth/plugins/callback`),
  which consumes the flow once within 15 minutes and seals the code, state and
  issuer to that machine through `UserHub`, queued for 5 minutes if it is
  offline. The machine checks the state, redeems the code itself, and reports
  the outcome in its `inbox-ack`; the page waits up to
  `OAUTH_RESULT_WAIT_MS` (10 s) for it and says "Signed in" only then.
  `GET /oauth/signed-in` is the page for a plugin that was already signed in.
  An unregistered `/oauth/plugins/callback` still bounces to the app's URL
  scheme for older clients.
- **Plugin moderation** — `GET /plugins/policy` publishes blocks and age
  ratings straight from Postgres; signed-in users record consent, block
  publishers, and file reports under `/api/plugins/*`. Reports are stored
  first, then posted to `PLUGIN_REPORT_SLACK_WEBHOOK` when it is set; a cron
  trigger (every 15 min) retries any that failed.

## Running on Node

`src/server.ts` serves the same app on Node (`@hono/node-server`), for Fly and
for self-hosting. `bun run build:server` bundles it to `dist/server.mjs`;
`apps/cloud/Dockerfile` builds an image from the repo root
(`docker build -f apps/cloud/Dockerfile .`). Configuration is environment
variables:

| Variable                               | What                                                                                                                                                                   |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLOUD_DATABASE_URL`                   | Postgres (direct, no Hyperdrive)                                                                                                                                       |
| `PUBLIC_BASE_URL`, `INSTANCE_NAME`     | As on the Worker                                                                                                                                                       |
| `REALTIME_URL`, `REALTIME_SIGNING_KEY` | Where realtime's internal API is, and the key cloud signs with                                                                                                         |
| `DATABASE_POOL_MAX`                    | Connections per process (default 4)                                                                                                                                    |
| `TRUSTED_PROXY`                        | `cloudflare` keeps `cf-connecting-ip` and the location headers only when the request came from a Cloudflare address; `none` (default) replaces them with the real peer |
| `SCHEDULED_WORK`                       | `off` skips the 15-minute plugin-report and rate-limit cleanup loop                                                                                                    |
| `PORT`, `HOST`                         | Listen address (default `0.0.0.0:8080`)                                                                                                                                |

plus the sign-in and plugin secrets listed in `src/node/config.ts`. On Node,
sign-in rate limits live in Postgres (`auth_rate_limit`, one atomic upsert per
check) instead of the `AuthRateLimiter` Durable Object. The scheduled loop
takes a Postgres advisory lock, so only one machine runs it at a time.

`fly.toml` deploys it as `codevisor-cloud` in `iad`, next to PlanetScale:
2 machines with 4 connections each. PlanetScale allows 25 connections and
Hyperdrive holds up to 15 until the cutover removes it.
`deploy-cloud.yml` deploys it once the Fly app holds its secrets; Fly is
where they live, not Actions.

### Moving the sign-in secrets to Fly (one time)

Some secrets exist only in the Worker, and `BETTER_AUTH_SECRET` can't change
without signing everyone out. The _Cloud secrets_ workflow (manual dispatch)
moves them from the Worker straight into Fly's secret store:

- **Ask for them:** `transfer` generates an X25519 key pair in memory and asks
  the Worker's `POST /api/ops/secret-transfer` for the secrets in
  `src/ops/secret-names.ts`. It sends a 5-minute token signed with
  `REALTIME_SIGNING_KEY` for that one purpose, bound to its public key.
- **What the Worker returns:** the values sealed to that key (X25519 +
  ChaCha20-Poly1305, as for inbox items), so they're unreadable in transit and
  in any log.
- **Single use:** the route refuses after the first successful call, using a
  Durable Object claim. It refuses without claiming if `BETTER_AUTH_SECRET` or
  `REALTIME_SIGNING_KEY` is missing, and every route closes on 2026-12-22.
- **Where they go:** the workflow opens the reply in memory and pipes it to
  `flyctl secrets import --stage`, and to a 1Password item when
  `OP_SERVICE_ACCOUNT_TOKEN` and the `OP_CLOUD_SECRETS_VAULT` variable are
  set. It prints names only.
- **Check:** `verify` asks the Worker and Fly (`POST /api/ops/secret-check`)
  for HMACs of every value, keyed by a fresh random challenge, and compares
  them. Each side also signs a random session token with Better Auth's cookie
  signing, and the other must verify it. That's how app session tokens are
  checked.

Fly's deploy only runs once Fly holds `CLOUD_DATABASE_URL`,
`BETTER_AUTH_SECRET` and `REALTIME_SIGNING_KEY`. A later PR removes both
routes and checks that they answer 404.

## Data

Accounts, sessions, api keys and everything else shared across hubs live in
Postgres (schema and migrations in [`packages/cloud-db`](../../packages/cloud-db)) (PlanetScale in production), reached through the `HYPERDRIVE`
binding. Each request and cron run opens its own small connection pool
(`src/request-scope.ts`) and closes it once the response and any `waitUntil`
work are done. The schema is `packages/cloud-db/src/schema.ts`; `bun run
db:generate` there writes a migration into its `drizzle/`, and `bun run
db:migrate` applies pending ones to
`CLOUD_DATABASE_URL` in one transaction with a 5 s lock timeout.

The Hyperdrive config must have query caching **disabled**: Hyperdrive does not
invalidate cached reads on writes, so a revoked api key or session would keep
working for up to a minute.

Every query from a Worker far from the database pays a full round trip to it
(measured: about 90 ms from SJC or LHR, 170 ms from Tokyo, 225 ms from Sydney),
so hot paths stay at one query each. A session lookup reads the session and its
user in one joined query (Better Auth `experimental.joins`). Machine api keys are
checked by `src/machine-keys.ts` with one indexed read and no writes, instead of
Better Auth's `verifyApiKey`, which writes usage columns twice per check. Auth
rate limits never touch the database: Better Auth counts them in an
`AuthRateLimiter` Durable Object per key (`src/auth-rate-limiter.ts`).

### Migrations ship before the Worker

`deploy-cloud.yml` migrates the database and only then deploys the Worker, so
for a moment the old Worker runs against the new schema. Every migration must
keep the running Worker working: add tables, nullable columns, or columns with
defaults; backfill with `UPDATE`. Dropping, renaming, retyping, making a column
required, or adding a constraint to an existing table is a separate, later PR
once no deployed code depends on the old shape, and it must be listed with a
reason in `packages/cloud-db/migration-contracts.json`. `bun run cloud:migrations:check` (part of
`bun run check`, the pre-push hook and CI) enforces this.

### Moving data from D1

`scripts/copy-d1-to-postgres.ts` copies a `wrangler d1 export` (which blocks
other D1 requests while it runs: a few seconds at our size) into an empty,
migrated database and verifies every row (`copy`, `verify`), and replays writes
D1 took after the copy (`reconcile <first> <final> [--apply]`, a three-way merge
that reports conflicts instead of overwriting them).

## Development

`bun run dev` at the repo root starts this Worker automatically (`wrangler
dev`, Durable Objects persisted under `tmp/.wrangler`) with `DEV_AUTH=1`, against
the worktree's own Postgres in `tmp/postgres`:

- No GitHub OAuth app needed — `POST /dev/login` (or the "Continue as Dev
  User" button) signs in a fixed local dev user.
- The database is migrated on boot.
- The app receives `CODEVISOR_DEV_CLOUD_URL` / `CODEVISOR_DEV_CLOUD_TOKEN`.

Standalone, `bun run --cwd apps/cloud dev` needs a Postgres in
`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE`. Tests run with
`bun run --cwd apps/cloud test` in workerd via `@cloudflare/vitest-plugin`: each
run starts its own Postgres (binaries shared in
`~/.codevisor-development/artifacts/postgres`, data under
`tmp/cloud-test-postgres`, removed afterwards), migrates a template once, and
gives every test file a fresh copy of it.

## Machine login flow

1. `codevisor auth login [--server https://cloud.example.com]` requests a
   device code (`POST /api/auth/device/code`, client id `codevisor-machine`).
2. The user opens `/device`, signs in (GitHub), and approves the code.
3. The CLI polls `/api/auth/device/token` → short-lived session token.
4. The machine generates its X25519 device keypair and exchanges the session
   for a long-lived api key (`POST /api/auth/api-key/create`) carrying
   `{ deviceId, publicKey }` metadata (`@codevisor/cloud-client
provisionMachine`).
5. It connects to `GET /connect` with `x-api-key` and speaks the hub protocol.
   Revoking the machine in app settings deletes the api key and drops it from
   the hub.

Apps connect to the same `/connect` with a session bearer token (or `?token=`
for browser WebSockets).

## Deploys (hosted instance)

### Sign in with Apple

iOS presents Apple's native authorization sheet directly. The app obtains a
single-use Cloud challenge, sets its nonce on the Apple request, then sends the
authorization code to Cloud. Cloud exchanges it for the configured native App ID
and verifies the signed identity token, audience, expiry, and nonce before
creating a session. Link challenges also bind the initiating account and session.

macOS uses `ASWebAuthenticationSession` with the associated Services ID; this
supports Developer ID distribution. Group the Services ID with the primary iOS
App ID so their verified Apple `sub` values resolve to the same
`account(provider_id, account_id)` and Cloud user. Email is not an identity key.

In Apple Developer, enable Sign in with Apple on the primary iOS App ID, associate
a Services ID with it, and register the Cloud domain and return URL:
`https://cloud.codevisor.dev/api/auth/callback/apple`. Create a Sign in with Apple
key associated with that primary App ID. For the hosted instance these are:

- Primary App ID: `com.dylanplayer.codevisor.ios`
- Native App ID / `APPLE_NATIVE_CLIENT_ID`: `com.dylanplayer.codevisor.ios` (public Worker variable)
- Services ID / `APPLE_CLIENT_ID`: `com.dylanplayer.codevisor.cloud`
- `APPLE_TEAM_ID`: `C4M7D4G7LG`
- `APPLE_KEY_ID`: `265B2BLJG5`

Store `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, and `APPLE_PRIVATE_KEY`
as Worker secrets. `APPLE_PRIVATE_KEY` is the complete PKCS#8 `.p8` file; keep it
out of Git and app bundles. For example, from `apps/cloud`:

```sh
bunx wrangler secret put APPLE_CLIENT_ID
bunx wrangler secret put APPLE_TEAM_ID
bunx wrangler secret put APPLE_KEY_ID
bunx wrangler secret put APPLE_PRIVATE_KEY < /secure/path/AuthKey_KEYID.p8
```

Push the implementation to `main` to run the Cloud deployment workflow. CI applies
the database migrations and deploys the Worker; do not deploy the hosted instance manually.

Client secret JWTs are generated with a five-minute lifetime when needed; they
do not require scheduled manual rotation. Rotate the private key through Apple
Developer and update the two corresponding Worker secrets when necessary.

Existing users can add a provider under **Account → Connected Accounts** in either
native app. Connected providers are listed there. The browser bridge for GitHub
and macOS Apple linking only establishes the app's session and redirects to the
selected provider; it has no account picker or completion UI. All native handoffs
return directly to the app, including failures. Linking supports Hide My Email,
never merges automatically by email, and cannot move an identity owned by another
Cloud user. Returning logins retain the original profile when Apple omits it.

The iOS target includes `com.apple.developer.applesignin`. CI attaches the declared
entitlements to the unsigned archive before cloud distribution signing, uses
automatic provisioning at export, and verifies the exported entitlement. The provisioning
profile must include Sign in with Apple. A physical-device development build must
use a registered, capable App ID; a worktree's unique simulator bundle ID does not
have production Apple credentials.

**Delete Cloud Account** in either app requires a recent session, revokes the
Apple refresh token, deletes Cloud account/session/machine credentials, and
disconnects and clears the account's relay hub. Deletion stops before removing
records if Apple revocation fails, so the user can retry. Local files and chats
stay on their machines. Individual provider unlinking is disabled so the Apple
refresh token remains available for deletion.

Validation covers separate Mac/iPhone browser sessions and native handoffs,
identity verification failures, state/token replay, linking, and deletion using
fake Apple endpoints and real Postgres/DO storage. Before App Store submission, also
complete a real Apple sign-in on a Mac and an iPhone, confirm both see the same
machines, and test deletion with a disposable Cloud account. This change does
not configure Apple's optional server-to-server account-change notifications.

### Continuous deployment

`.github/workflows/deploy-cloud.yml` deploys continuously from `main`
(path-filtered): a check that the database secret, Hyperdrive config and
`REALTIME_SIGNING_KEY` exist → typecheck + tests of cloud, realtime and their
shared packages → `bun run db:migrate` → Worker secrets synced (including
`REALTIME_SIGNING_KEY`; realtime derives its public keys from it)
from the repo's Actions secrets (`PLUGIN_REPORT_SLACK_WEBHOOK`, and
`MCP_GITHUB_CLIENT_ID` + `MCP_GITHUB_CLIENT_SECRET` for the GitHub plugin,
`MCP_SLACK_CLIENT_ID` and optional `MCP_SLACK_CLIENT_SECRET` for Slack;
each step skips when its secrets are empty) → `wrangler deploy` to
`cloud.codevisor.dev` → health check → `realtime:import`, which copies
pre-split inboxes, routing keys, iroh endpoints and Sentry installations from
Postgres into realtime without overwriting newer realtime state. A deploy restarts each hub and drops
its WebSockets — Durable Object sockets cannot be drained — but clients ride
that out on their own: they reconnect with jittered backoff and resume their
sessions inside the hub's grace window, with frames buffered meanwhile
replayed in order. (An earlier staged canary rollout was removed: session
resume made the global reconnect blip invisible, and the orchestration wasn't
worth its complexity.)

Schema changes must be **additive-only** (old code briefly runs against the
new schema during a deploy; see [Migrations ship before the Worker](#migrations-ship-before-the-worker)).
`UserHub`'s internal SQLite migrations live in
`apps/realtime/src/hub-schema.ts` and are append-only, applied per-hub on wake.

The signing key is an Ed25519 JWK: `bun run --cwd apps/cloud realtime:keygen`
prints a new one. Rotate by giving the new key a new `kid`; realtime accepts
every key listed in `REALTIME_PUBLIC_KEYS`.
