# @codevisor/realtime

The realtime half of Codevisor Cloud: moving bytes between a user's devices and
knowing who is online. It runs on Cloudflare Workers with one `UserHub` Durable
Object per account. Everything about accounts, sign-in and data lives in
[`apps/cloud`](../cloud/README.md).

Two rules keep the split honest:

- **Realtime never touches Postgres.** It trusts tickets and internal tokens that
  cloud signs (Ed25519, `@codevisor/cloud-realtime`) and verifies them itself
  with `REALTIME_PUBLIC_KEYS`.
- **Cloud never holds sockets.** When cloud needs to tell a device something
  (a machine was removed, a session signed out, an OAuth callback arrived) it
  calls realtime's internal API.

## What it serves

| Path                               | What                                                                |
| ---------------------------------- | ------------------------------------------------------------------- |
| `GET /connect`                     | Device WebSockets into the account's `UserHub`                      |
| `POST /i/:id`, `POST /hooks/i/:id` | Public webhook inboxes, queued per device until acked               |
| `POST /push/{linear,sentry}`       | Provider pushes, also under `/hooks/push/*`, fanned out to inboxes  |
| `POST /api/relay/authorize`        | iroh relays asking whether an endpoint id belongs to a known device |
| `/internal/v1/*`                   | Cloud's internal API (cloud-signed bearer token only)               |

`src/paths.ts` is the list of these paths; anything else belongs to cloud.

## Connecting

A device presents a **connect ticket** (`x-codevisor-ticket` header or
`?ticket=`), which cloud issues from `POST /api/realtime/tickets` for a machine
api key or an app session. Tickets last an hour and can be reused for
reconnects, so a realtime deploy's reconnect storm never reaches cloud.

Older apps and servers still send their api key (`x-api-key`, `?apiKey=`) or
session (`Authorization`, `?token=`) to `/connect`. Realtime forwards that
credential to cloud's ticket endpoint and continues with the ticket it gets
back, so nothing changes for them.

Revocation is immediate: removing a machine or deleting a session makes cloud
call realtime, which closes the device's sockets and refuses tickets issued
before that moment (for a session, any ticket at all).

## State

`UserHub` keeps, per account: the machine list and presence, resume sessions,
per-device queues for webhook and OAuth items, inbox registrations and their
routing keys, iroh endpoints, role leases, credential coordination, and
revocations. Its SQLite migrations are in `src/hub-schema.ts` and are
append-only.

`RealtimeDirectory` is a tiny Durable Object per lookup key, so realtime can
route without Postgres: `inbox:<id>` → account, `route:<route>:<key>` → inboxes,
`endpoint:<id>` → device, `sentry:<uuid>` → organization. The hub writes them
whenever its own state changes.

Inboxes, routing keys, iroh endpoints and Sentry installations used to live in
Postgres. `apps/cloud`'s `realtime:import` copies what is still there into
realtime after every deploy, without overwriting anything realtime already
has, and cloud imports a pre-split inbox the first time its machine asks for
it again. The Postgres tables stay until a later contract migration drops
them.

## Development

`bun run --cwd apps/realtime test` runs in workerd (`@cloudflare/vitest-plugin`)
with no database, and the ops tooling's tests on Node. `bun run dev` runs this
Worker on the cloud port, forwarding non-realtime paths to the local Node cloud
the way production does.

## Deploying

This Worker is `codevisor-cloud`, with `cloud.codevisor.dev` as its custom
domain. It serves realtime's paths and forwards the rest to the Node cloud on
Fly. `deploy-cloud.yml` reads who answers `https://cloud.codevisor.dev/health`
(`bun run realtime-ops served`). Once realtime does, CI deploys it with
`realtime-ops deploy`, which checks it live and rolls back on failure. While the
old combined Worker still answers, CI leaves the Worker alone: only the
**Cloud realtime** workflow's go-live changes it ([GO-LIVE.md](GO-LIVE.md)).
