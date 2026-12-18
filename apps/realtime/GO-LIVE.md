# Putting realtime on cloud.codevisor.dev (go-live runbook)

Before: `cloud.codevisor.dev` is the custom domain of the `codevisor-cloud`
Worker, which runs the combined build (cloud and realtime, Postgres through
Hyperdrive). Active version `14d120b8-3960-459b-b524-88e1d7763e20`.

After: the same Worker, same custom domain, runs the realtime build. It serves
realtime's paths itself and forwards everything else to the Node cloud on
`codevisor-cloud.fly.dev`. **No DNS record or custom domain changes, ever:**
go-live and rollback are Worker deploys. Durable Objects keep their data,
because the Worker's name doesn't change.

## How forwarding keeps the client's address

The Worker drops every `cf-*` and `x-codevisor-*` header a request arrives
with, then adds `x-codevisor-forward: FORWARD_SECRET` and the client's address
and place from Cloudflare (`x-codevisor-client-ip`, `-country`, `-continent`,
`-latitude`, `-longitude`). The Node cloud takes those as `cf-connecting-ip`
and friends only when the secret matches its own `FORWARD_SECRET`; otherwise
it uses the connecting address. `/health/edge` on Fly reports
`{ edge, via, client }`, so a check can see exactly what Fly trusted.

Each forwarded response carries `server-timing: cloud-forward;dur=<ms>`, and the
Worker logs `{"event":"cloud_forward","method","status","ms"}` for every
forwarded request, so the extra hop is measured in production too.

## When Fly is down or slow

The Worker normally waits 3 s for Fly's response headers. Sign-in requests
under `/api/auth/*` get 15 s. Sandbox long polls at `/api/sandboxes/:id/wait`
get 55 s to cover the cloud's 50 s wait. Once the headers arrive, the
download can continue. A GET or HEAD whose connection fails is retried once. A
timed-out request is never retried, and neither is any other method. On
failure the client gets `503` with `Retry-After: 5` and
`{"error","code":"cloud_unavailable","retryable"}`. `retryable` is false only
for a failed non-GET, which may have reached Fly. Browsers asking for a page get
one that reloads itself. After a failure each Worker copy answers that `503`
straight away for 10 s, letting one request a second through to test Fly. A
request that gets an answer from Fly closes it again. The forward logs record
`outcome` (`ok`, `timeout`, `error`, `breaker`) and `attempts`.

## Steps (production needs an explicit go for each)

| #   | Do                                                                                       | What changes                                                                                                                                                                                                                                     | Rollback                                                                 |
| --- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| 1   | Rehearse (below).                                                                        | Throwaway resources only.                                                                                                                                                                                                                        | **rehearsal-teardown**.                                                  |
| 2   | Add `CLOUD_FORWARD_SECRET` (32 random bytes, hex) to the `cloud-production` environment. | Nothing yet.                                                                                                                                                                                                                                     | Delete it.                                                               |
| 3   | Merge this PR.                                                                           | **Fly:** deploys with `FORWARD_SECRET` and the plugin-report loop on (reports are claimed before posting, so the combined Worker's cron and Fly never post one twice). **Worker:** CI sees the combined Worker on `/health` and leaves it alone. | Revert the PR.                                                           |
| 4   | Run **Cloud realtime**, target `production`, action `preflight`.                         | Nothing. Checks the combined Worker serves the host, Fly answers, Fly trusts a forwarded address with this secret, the host is the Worker's custom domain, one version is active; records the DNS records.                                       | —                                                                        |
| 5   | Run action `go-live`.                                                                    | One `wrangler deploy` of realtime to `codevisor-cloud`, secrets in the same version. Every device reconnects once. All cloud traffic moves from the combined Worker to Fly. If any check fails, it redeploys `14d120b8` by itself.               | Action `rollback`, `rollback_to` `14d120b8-3960-459b-b524-88e1d7763e20`. |

### What go-live checks after the deploy

1. Cloudflare's `/internal/health` on the host reports the new version 3 times in a row.
2. Through the host: `/health/edge` says `edge: true, via: worker` with a client address, discovery and `get-session` answer 200 from Fly, `/connect` answers 426 from realtime.
3. The host's DNS records are exactly what preflight recorded.
4. It times 20 requests to `/.well-known/codevisor` through the host and straight to Fly, and prints p50/p95 of both and of the Worker→Fly leg.

Any failure in 1–2 redeploys the previous version and waits until Cloudflare
reports it active and the host answers from it.

After go-live, every deploy from main finds realtime on `/health` and runs
`realtime-ops deploy`: the same deploy and checks, rolling back to the previous
realtime version on failure. Rolling back to `14d120b8` puts the combined
Worker back, and CI leaves it alone again.

## Rehearsal (required before step 5)

**Cloud realtime** with target `rehearsal` runs the same commands against
`realtime-rehearsal.codevisor.dev`, the throwaway Worker
`codevisor-realtime-rehearsal`, and the throwaway Fly app
`codevisor-realtime-rehearsal` (the real cloud image with a dead database URL).
`rehearsal-setup` deploys a stand-in for the combined Worker (same Durable
Object migrations and cron, `/health` answering `{ ok: true }`) with the
hostname as its custom domain, and the Fly app. `inject_failure: after-deploy`
is refused for production. `rehearsal-teardown` deletes the Worker, which
removes its custom domain and that hostname's record, and the Fly machines.
The stand-in runs the real hub classes and serves realtime's paths like the
combined Worker did (not `/internal/*`). `exercise` (rehearsal only) signs in
with dev auth and checks the session, an old client's `/connect`, the catalog
download, a 1 MB upload and the start of GitHub sign-in through the forward.
`exercise --hold <seconds>` keeps a device connected across a deploy.

**Deploy cloud** run by hand with target `rehearsal` deploys any ref the way a
merge to main deploys production: it migrates the rehearsal's throwaway
database (`REHEARSAL_DATABASE_MIGRATION_URL`), deploys the Node cloud to the
rehearsal Fly app with the config `realtime-ops fly-config --app cloud` derives
(the same command production deploys `apps/cloud/fly.toml` through, refusing
any rehearsal config that still names production), and deploys realtime. It
skips the build and tests to keep the shared deploy queue short. Production
deploys only from main; `inject_failure: cloud-unhealthy` (rehearsal only)
starts the new release on a port it can't open, to prove the old one keeps
serving. `fly-rollback --to <release>` puts an earlier Node cloud release's
image back one machine at a time, for either target: it takes a machine out
of traffic, moves it to the old image, waits for its health checks to pass and
puts it back before touching the next. A machine that doesn't get healthy stops
the rollback and stays out of traffic.

**The hosted MCP** goes live when this merges: it turns the `/mcp` forward on
(`FORWARD_MCP_TO` in `wrangler.jsonc`, mapped to each target's MCP app) and
makes Deploy cloud deploy `apps/mcp` to `codevisor-mcp`, or
`codevisor-mcp-rehearsal`, with a deploy token for that app alone
(`FLY_MCP_API_TOKEN` in production). Without the token, or if that deploy
fails, the run stops before realtime turns the forward on. Any signed-in account can
then connect an agent; the apps show Connected Agents only behind the
Connected Agents feature flag. To switch it off in an emergency, stop the
hosted MCP (`flyctl scale count 0 --app codevisor-mcp`, `/mcp` answers 503) or
roll realtime back to the version before this (`/mcp` answers 404). To cut one
agent off, disconnect it in Connected Agents. `fly-rollback` with
`fly_app: mcp` redeploys an earlier hosted MCP release.

Every step records the host's authoritative DNS every 250 ms and keeps it as
the `dns-watch-*` artifact.
