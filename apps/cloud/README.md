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

Cloud runs on Node (`src/server.ts`) on Fly. On `cloud.codevisor.dev` the
realtime Worker serves realtime's paths and forwards the rest to Fly, with the
client's address ([go-live runbook](../realtime/GO-LIVE.md)). The tests run the
same `src/app.ts` and the real realtime Worker together in workerd
(`test/harness/`), plus Node tests for the server itself (`test/node/`).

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
Hyperdrive holds up to 15 until it's deleted after go-live.
`deploy-cloud.yml` deploys it once the Fly app holds its secrets; Fly is
where they live, not Actions.

### Where the cloud's secrets live

The cloud's secrets (`src/ops/secret-names.ts`) live in Fly's secret store,
with a copy in 1Password. They were moved there once from the Worker by a
sealed, single-use transfer. That transfer and its check routes have since
been removed; CI checks that `/api/ops/*` answers 404. To change one, update
it with `flyctl secrets set` and in 1Password. `REALTIME_SIGNING_KEY` is also
an Actions secret, because CI signs with it.

## Private iPhone builds

Codevisor Cloud accepts uploads from authenticated Macs. The Mac app keeps
iOS Distribution off by default.

For self-hosted deployments, apply migration `0009_ios_release` and deploy
both Cloud and realtime. Set `IOS_DISTRIBUTION_ENABLED=1` on Cloud to enable
uploads. Use a public HTTPS origin in `PUBLIC_BASE_URL`,
the existing archive bucket and the scheduled cleanup worker. Keep request
paths under `/ios-install/` out of logs and analytics. They contain the download
key. Local HTTP development servers cannot deliver an iOS installation.

Enable **iOS Distribution** in the Mac app under Settings → Developer →
Experimental Features. In a project chat running on that Mac, ask for an
iPhone build. Pair the phone with Xcode first and sign in to a paid team with
automatic signing. Enabling the feature lets local project chats run build scripts and sign apps with Xcode.
Xcode may register a connected device. For an offline phone the team must
already have registered it. For updates, retain the bundle identifier and
signing team and increment the build number.

Signed builds stay on the Mac for up to 30 minutes. Tap **Download** on the
build card in the iPhone chat to start the upload, then finish installation
in Safari and iOS. The Mac encrypts the package in 4 MiB
parts with a fresh key. Cloud stores a digest of the key and the app metadata.
The install page, manifest and package are bearer links. Anyone holding the
link can download the app. Cloud sees the key during the HTTPS handoff and
decrypts the package for iOS. The link expires 15 minutes after upload starts.
The limits are 512 MiB per app and four active uploads per user, including
unfinished uploads. The scheduled sweep removes expired data. Turning off the
Mac flag blocks new actions and link retrieval in chat. Already issued links
remain valid until expiration unless Cloud disables the feature.

## Sandboxes

The cloud manages cloud-provider sandboxes (Daytona, E2B, InstaBox, Runpod, Vercel, Modal), so
none of the user's devices has to be online to create, wake, pause or destroy
one. The code is in `src/sandboxes/`; the provider interface every provider
implements is `SandboxLifecycle` in `packages/sandboxes/src/lifecycle.ts`
(create, start, stop, destroy, status, plus exec). Every input and output is
plain data (`serveLifecycleCall`), so a Mac can later serve the same calls for
Tart and Apple containers over its realtime connection.

- **Consent.** Nothing is stored until the person agrees to the statement
  (`PUT /api/sandbox-consent`, apps only; a machine key can't agree). Removing
  the last provider deletes everything stored for sandboxes.
- **What's stored.** Provider keys; the user's machine environment, exactly the
  namespaces the apps sync to every machine (`MACHINE_ENVIRONMENT_NAMESPACES` in
  `@codevisor/api`, checked against the app's list), the skill files they
  reference, and git sign-ins. All of it is in `sandbox_secret`, sealed with
  AES-256-GCM under a per-user key derived (HKDF-SHA256) from
  `SANDBOX_SECRETS_KEY`, bound to its user, kind and name. Values are opened
  only to use them and are never logged or returned to any client.
- **`SANDBOX_SECRETS_KEY`** is `<version>:<32 bytes, base64url>` entries,
  comma-separated; the highest version seals and every listed version opens,
  so rotating is adding a version. Generate an entry with
  `bun run --cwd apps/cloud sandbox:keygen` (pass a higher version to rotate).
  It's required on Fly: the Node cloud refuses to start without a valid one,
  and the deploy stops before migrating if the Fly app doesn't have it. The dev
  launcher generates a private key under the worktree's Wrangler data directory
  when no key is configured. Keep that file with the development database.
  Running Cloud directly without a key disables sandbox storage.
- **Create** runs in the cloud: the provider's sandbox, Codevisor installed with
  a cloud-minted invite, the machine environment copied in, the repository
  cloned and the agent started, all through the provider's exec API. The guest
  contacts its own server over loopback with `curl` on all three platforms. A sandbox never
  gets a sign-in's sealing key: `credential: {id, key}` becomes
  `{id, cloud: true}`, and the sandbox asks
  `POST /api/machine/sandbox-credentials/:id/token` for the current token. The
  cloud refreshes it under the same hub lease machines use.
- **Managed Codex and Claude Code workspaces** have an account-scoped ID and a replaceable
  sandbox assignment. Cloud encrypts project metadata, the last reported
  Git branch and the chat key in its sandbox secret store. Managed runners
  can read legacy archives with a device handoff. Cloud rejects new runner
  archive uploads. Full-server background saves include only chat data.
  Transcripts and tool output can contain code.
- **Sandbox chat backups.** The realtime Worker binds the private R2 bucket
  `codevisor-sandbox-archives` as `SANDBOX_ARCHIVES`. Rehearsal uses the
  separate `codevisor-sandbox-archives-rehearsal` bucket. Keep public access
  and automatic object expiry off. Cloud uses its internal realtime token
  and forwarding secret. Local Wrangler uses local storage.
  Postgres holds managed runner transcripts, including prompts, messages,
  tool bodies and session state. Before releasing a runner, Cloud links any
  unassigned chats on that device to its workspace. A replacement runner
  reconnects to those chats in Postgres. Reading, archiving and reconnecting
  managed chats require no R2 requests. Transcripts contain attachment
  references. Managed runners encrypt originals in 1 MiB parts and store
  previews separately in R2. Postgres holds the encrypted metadata and
  object keys. Only the active runner can fetch an attachment for its
  project. Incomplete uploads and files for removed projects are eligible
  for cleanup after a day. Keep earlier versions of
  `SANDBOX_SECRETS_KEY` available when rotating keys.
  Updated full servers encrypt files in 4 MiB pieces and reuse uploaded
  pieces. The device-sealed package in Postgres contains the file index,
  decryption keys and pushed branch name. A Mac acknowledges the version it
  imported and leaves the backup available to other authorized devices.
  An updated Mac can also migrate a single-request package after decrypting
  it and confirming that it contains only chat files and optional branch
  metadata. Cloud splits the original ciphertext and preserves all original
  recipients. Legacy Git bundles stay on the existing device handoff path.
  Full servers publish only complete uploads. Failed saves preserve the
  last published copy. Cleanup removes retired objects and uploads abandoned
  for a day. No repository checkout, unpushed commits or working tree is
  included in a new backup.
- **Recovery** waits for the provider to report the sandbox gone and the
  previous device to go offline. Maintenance replaces a live workspace.
  Idle workspaces wait for wake. A fresh machine clones the repository,
  checks out the pushed branch when available and reconnects the chats.
  Moving an archived workspace to another profile updates the assignment
  and retires the source in a single transaction after setup succeeds.
- **Destroy** releases a managed runner after checking for active chats.
  Unpushed changes stay on the disk and are lost when it is destroyed.
  Archiving a full-server sandbox saves an encrypted archive of its chats
  and the name of its pushed branch to Cloud before releasing the machine.
  Uncommitted changes and unpushed commits are never saved.
- **Tending** runs every two minutes under an advisory lock. It pauses idle
  sandboxes, renews providers with time limits and recovers interrupted setup.
  It reads each record when its turn comes and writes it only if nobody else has
  changed it since, so it can't undo a pause that happens while it checks.
- **The release channel** of a new sandbox is the one the request names, then that
  of the machine that starts it, then the account's `updateChannel` setting. When
  nobody set one, a sandbox is Alpha if every machine of the account that reports a
  channel runs Alpha.
- **The clone** runs detached on the sandbox, and Cloud looks at it every two
  seconds. So it may outlast a provider's command limit, also on an older server
  that answers only when its clone ends.
- **Pausing** on Daytona, Modal and Vercel ends every process on the sandbox. Cloud
  first asks its server to pause the chats, as an update does, so their turns
  continue after the wake. E2B and InstaBox keep the processes, and a turn goes on
  by itself.
  A worker renews its setup lease every 15 seconds. After a minute without a
  renewal, a replacement can claim that attempt and continue on the same VM.
  The previous worker can no longer update the record. Cancellation takes
  precedence over recovery. If a restart interrupted a workspace operation
  whose result is unknown, setup fails without repeating that operation.
- `SANDBOX_INSTALL_URL`, `SANDBOX_SERVER_ARCHIVE_BASE` and `SANDBOX_DEV_INSTANCE`
  point sandboxes at a development build; unset in production.
- `SANDBOX_CLOUD_URL` is the address a sandbox on a provider's network uses to
  reach this cloud, when that differs from the advertised API address.

New sandboxes install the server from the app's update channel. When a client omits
`releaseChannel`, the cloud uses the synced update preference and defaults to Stable.
Development archive overrides take precedence over both channels.

### Runpod GPUs

Create a scoped key under [Runpod Credentials](https://console.runpod.io/user/credentials)
with Developer API access to Pods (Read and Write) and Catalog (Read).
Team roles also need Terminal access. Add it under Settings › Sandboxes › Runpod.
Codevisor lists NVIDIA GPUs on Secure Cloud with the current hourly list price per GPU.
The actual bill includes the GPU count and storage. Capacity is checked again at creation.

Use a trusted Debian or Ubuntu image running as root, or a Pod template based on one.
Codevisor overrides the startup command and ports and uses the Runpod v2 exec API.
The sign-in and workspace live under `/workspace/codevisor`. On wake, Codevisor
reinstalls the server from the sandbox's release channel on local disk to avoid
unpacking dependencies on network storage. Stopping a Pod clears its container
disk, so Codevisor refuses to pause one and never pauses an idle one, even if an
older profile has a saved timeout. Delete the Pod to stop its charges. If Runpod
stops a Pod, only the volume is kept, and waking it requires a free GPU on the
original host. During maintenance, Cloud clears a previously scheduled stop
only if it still matches the deadline Codevisor recorded.

### Daytona

Linux sandboxes and Macs run on Daytona v2, Windows and self-hosted Daytona on
v0. The sandbox's ID tells the two apart. A v2 sandbox may only run for a limited
time, 24 hours on Daytona's Starter plan. Codevisor creates it as persistent, so
that it stops at the limit and keeps its disk, and renews the limit while it
works. The API key needs write and delete access to Sandboxes and write access to Images.
A key that can’t delete is refused, because archived sandboxes would keep costing money.

Codevisor moves Linux sandboxes from v0 to v2 while they are paused, or first
when someone wakes one. A sandbox that never pauses moves after 30 idle minutes.
`move` in the sandbox's record holds the step:

1. `listing`: start the original, hash every file in Codevisor's home, pause it.
2. `archiving`: Daytona archives the original and imports a copy into v2.
3. `comparing`: start the copy and compare its files with the list.
4. `moved`: the sandbox runs on the copy. The first successful wake deletes the
   original.

One server at a time holds the move and renews its claim. If it stops, another
server continues at the recorded step. A copy with any difference is deleted, and
the sandbox stays on the original. Codevisor tries again after an hour, or after
four hours when someone was waiting for the sandbox.

### Windows guests

Daytona and InstaBox support `platform: "win32"`. The Windows installer needs the
`windows-x64` entry in the selected server manifest. The cloud checks the archive
URL and reads its checksum before requesting a VM. The guest verifies the
download before extraction. The release job bundles the server, CLI, plugins and
workers and includes their native dependencies and portable tools. Setup works
offline once the archive has downloaded. The server runs in the interactive
user's session so screen sharing and Computer Use can access that desktop.

During setup the cloud sends settings, sign-ins and reconciliation requests in
one provider command. The guest applies them in order over loopback. It returns
the missing skill hashes and any optional steps that failed. Only missing skill
archives cross the provider connection. A new Windows chat starts installation
of its selected harness. Changing the selection during setup also prepares the
new choice. Restores and starts without a selected harness keep all the user's
harness preferences.

Use a Windows image that signs in to a desktop at boot. To share system sound,
the image also needs a default playback device. A virtual device works. See
[Windows desktop requirements](../server/WINDOWS.md#enable-the-desktop).

To test an unpublished build, follow [the Windows build instructions](../server/WINDOWS.md#build-from-a-checkout).
Serve `codevisor-server-windows-x64.tar.gz` and its adjacent `.sha256` over HTTPS
at a location reachable from both cloud and guest. Set
`SANDBOX_SERVER_ARCHIVE_BASE` to that directory on the development cloud.
Keep provider keys in the encrypted account store.

## Data

Accounts, sessions, api keys and everything else shared across hubs live in
Postgres (PlanetScale us-east-4; schema and migrations in
[`packages/cloud-db`](../../packages/cloud-db)). The Node cloud keeps a
long-lived pool per machine (`DATABASE_POOL_MAX`). The schema is
`packages/cloud-db/src/schema.ts`; `bun run db:generate` there writes a
migration into its `drizzle/`, and `bun run db:migrate` applies pending ones
to `CLOUD_DATABASE_URL` in one transaction with a 5 s lock timeout.

Hot paths stay at one query each. A session lookup reads the session and its
user in one joined query (Better Auth `experimental.joins`). Machine api keys are
checked by `src/machine-keys.ts` with one indexed read and no writes, instead of
Better Auth's `verifyApiKey`, which writes usage columns twice per check. Auth
rate limits are one atomic upsert per check in `auth_rate_limit`
(`src/postgres-rate-limit.ts`).

### Migrations ship before the code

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

`bun run dev` at the repo root starts this server automatically with
`DEV_AUTH=1`, behind the local realtime Worker (`wrangler dev` in
`apps/realtime`, Durable Objects persisted under `tmp/.wrangler`), against the
worktree's own Postgres in `tmp/postgres` (`packages/devtools/src/dev-cloud.ts`;
`bun run net:e2e` starts the same stack under `tmp/net-e2e`):

- No GitHub OAuth app needed — `POST /dev/login` (or the "Continue as Dev
  User" button) signs in a fixed local dev user.
- The database is migrated on boot.
- The app receives `CODEVISOR_DEV_CLOUD_URL` / `CODEVISOR_DEV_CLOUD_TOKEN`.

Standalone, `bun run --cwd apps/cloud build:server` and then `bun run --cwd
apps/cloud start` need a migrated Postgres in `CLOUD_DATABASE_URL` and a
`PUBLIC_BASE_URL`. Tests run with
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
as secrets of the `codevisor-cloud` Fly app, and in 1Password. `APPLE_PRIVATE_KEY`
is the complete PKCS#8 `.p8` file; keep it out of Git and app bundles. For example:

```sh
flyctl secrets import --app codevisor-cloud <<'SECRETS'
APPLE_PRIVATE_KEY="""<contents of AuthKey_KEYID.p8>"""
SECRETS
```

Push the implementation to `main` to run the Cloud deployment workflow. CI applies
the database migrations and deploys; do not deploy the hosted instance manually.

Client secret JWTs are generated with a five-minute lifetime when needed; they
do not require scheduled manual rotation. Rotate the private key through Apple
Developer and update the two corresponding Fly secrets when necessary.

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
(path-filtered):

1. Checks that the database secret and `REALTIME_SIGNING_KEY` exist.
2. Typechecks and tests cloud, realtime and their shared packages.
3. Runs `bun run db:migrate`.
4. Deploys the Node cloud to Fly once Fly holds its secrets, and checks its health.
5. Reads who answers `cloud.codevisor.dev/health` (no Cloudflare token needed). Once it's split, it
   syncs realtime's secrets, deploys the realtime Worker with its path routes,
   and waits until `/internal/health` reports the new version (see
   [apps/realtime](../realtime/README.md)).
6. Runs `realtime:import` and checks `cloud.codevisor.dev`.

A realtime deploy restarts each hub and drops its WebSockets (Durable Object
sockets cannot be drained), but clients ride that out on their own: they
reconnect with jittered backoff and resume their sessions inside the hub's
grace window, with frames buffered meanwhile replayed in order.

Schema changes must be **additive-only** (old code briefly runs against the
new schema during a deploy; see [Migrations ship before the code](#migrations-ship-before-the-code)).
`UserHub`'s internal SQLite migrations live in
`apps/realtime/src/hub-schema.ts` and are append-only, applied per-hub on wake.

The signing key is an Ed25519 JWK: `bun run --cwd apps/cloud realtime:keygen`
prints a new one. Rotate by giving the new key a new `kid`; realtime accepts
every key listed in `REALTIME_PUBLIC_KEYS`.
