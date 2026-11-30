# @codevisor/cloud

The Codevisor Cloud instance: sign in once, see all your machines, and connect
to them from anywhere through an **end-to-end encrypted relay** — no VPN, no
port forwarding.

One Cloudflare Worker contains the whole plane:

- **Auth** — [Better Auth](https://better-auth.com) on Postgres: Apple and GitHub OAuth for
  apps, RFC 8628 device flow for `codevisor auth login`, long-lived revocable
  api keys as machine credentials.
- **`UserHub` Durable Object** — one per account. Apps and machines dial in
  over WebSockets (hibernation: idle machines cost ~nothing); the hub tracks
  presence and routes relay frames between peers. Placement follows the first
  device to touch the account: every hub access passes a location hint derived
  from the request's geolocation (`src/location-hint.ts`), so hubs spawn near
  their users instead of wherever Cloudflare's default placement lands.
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
  that device's queue in `UserHub` until it acks (7-day TTL).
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

## Data

Accounts, sessions, api keys and everything else shared across hubs live in
Postgres (PlanetScale in production), reached through the `HYPERDRIVE`
binding. Each request and cron run opens its own small connection pool
(`src/request-scope.ts`) and closes it once the response and any `waitUntil`
work are done. The schema is `src/db/schema.ts`; `bun run db:generate` writes a
migration into `drizzle/`, and `bun run db:migrate` applies pending ones to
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
reason in `migration-contracts.json`. `bun run cloud:migrations:check` (part of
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
(path-filtered): a check that the database secret and Hyperdrive config exist →
typecheck + tests → `bun run db:migrate` → Worker secrets synced
from the repo's Actions secrets (`PLUGIN_REPORT_SLACK_WEBHOOK`, and
`MCP_GITHUB_CLIENT_ID` + `MCP_GITHUB_CLIENT_SECRET` for the GitHub plugin,
`MCP_SLACK_CLIENT_ID` and optional `MCP_SLACK_CLIENT_SECRET` for Slack;
each step skips when its secrets are empty) → `wrangler deploy` to
`cloud.codevisor.dev` → health check. A deploy restarts each hub and drops
its WebSockets — Durable Object sockets cannot be drained — but clients ride
that out on their own: they reconnect with jittered backoff and resume their
sessions inside the hub's grace window, with frames buffered meanwhile
replayed in order. (An earlier staged canary rollout was removed: session
resume made the global reconnect blip invisible, and the orchestration wasn't
worth its complexity.)

Schema changes must be **additive-only** (old code briefly runs against the
new schema during a deploy; see [Migrations ship before the Worker](#migrations-ship-before-the-worker)).
`UserHub`'s internal SQLite migrations live in
`src/user-hub.ts` and are append-only, applied per-hub on wake.
