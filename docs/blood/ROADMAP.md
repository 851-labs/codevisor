# Blood roadmap

The order of the work that moves Codevisor to Blood. Work with an outside deadline comes first, wherever it lives.

## With a deadline

### Move Daytona sandboxes to Daytona v2

**Status:** in progress since December 31. **Must be live before January 7, 2027.**

Daytona shuts down v0 containers on January 7 for Tier 1 accounts, and on January 21 for Tier 3 accounts and startup credits. People connect their own Daytona accounts, so the earlier date counts for everyone, whichever tier we have.

**Where we are.** We use Daytona SDK 2.x, but only Macs go through its v2 API. [`daytona-sdk.ts`](../../packages/sandboxes/src/daytona-sdk.ts) imports `@daytona/sdk/v0` for everything else: creating, starting, stopping, listing and deleting Linux and Windows sandboxes. When v0 stops, new ones can't start, and paused ones may be out of reach for good.

**Where it ships.** Codevisor Cloud creates and pauses Daytona sandboxes, through `packages/sandboxes`. That code stays TypeScript, so this ships with a cloud deploy and doesn't wait for the Blood server. If a provider field changes, check the Blood server's version of it too.

**Steps**

1. Check which tier and shutdown date our account has, and whether Windows sandboxes stop on the same dates. Read the paused sandboxes that exist on v0, before anything changes.
2. Create new Linux sandboxes on v2: image and setup commands, snapshots, CPU, memory and disk, labels, logs. Do the same for Windows, if v0 stops for it too.
3. Keep the pause behavior. v2 has no archive state, and it limits how long a sandbox may run. Sandboxes have to be persistent, and stop instead of being deleted when that limit is reached.
4. Preserve paused work. Daytona imports a v0 sandbox into v2 only when it is archived, and leaves the original in place. For each paused sandbox: archive, import, start it once, check that its files and unpushed commits are there, then store the new ID in its record. Keep the original until that check has passed. Imports don't carry volumes, secrets, preview addresses or memory.
5. Keep reading v0 until no record points to it. A sandbox that can't be imported says so in the app, with what the person can still do before the date.
6. Tell people whose API key lacks access to v2 what to change, and correct the setup text that asks them to turn on v0.
7. Remove the v0 client after the last shutdown date.

**Done when** a new Linux sandbox starts, pauses, wakes and is deleted on v2 with a real account, a sandbox paused on v0 wakes on v2 with uncommitted and unpushed work intact, and an account without v2 access gets a clear message.

Daytona's guide: [Migrate from Daytona v0](https://www.daytona.com/docs/migrate-from-v0).

## In order

1. **Server on every platform.** Linux, sandboxes and Windows at the level of the Mac.
2. **New client.** Foundation first, then one owner for each area in [features](features/README.md), then Linux and Windows.
3. **Icons.** One set of our own for all clients, from [`design/icons`](../../design/icons).
4. **Update path.** The last Swift version crosses to Blood and can go back, as in [UPDATE-PATH.md](UPDATE-PATH.md).
5. **Error reports.** The Blood client reports crashes and errors to Sentry as the Swift app does: release and channel, readable stack traces for Mac, Linux and Windows, what happened before, nothing private, and off when someone turned it off. The Blood server already sends errors, so check that its traces are readable and its releases match. Has to work before Alpha switches, because that is when we need it most.
6. **Look and feel.** Compare every screen with the Swift app, and measure how fast it responds.
7. **Code quality.** Explicit states everywhere, enforced by a check.
8. **Switch Alpha.** Only after someone has said yes to it.
9. **CI.** Shorter and simpler, once only Blood is left to build.

## Requests for today's apps

Small things that come up while the Swift apps are still the ones people use. Each one is fixed there and noted in [features](features/README.md), so that the Blood client does it from the start.

| Request                                                                                                                 | Where                           | Status      |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ----------- |
| The feed's composer sometimes moves the cursor to the start while someone types                                         | Mac and iPhone, seen in 0.1.121 | Next        |
| The feed's Post button shows a spinner while it sends, and the composer uses the current sheet style with round buttons | Mac and iPhone                  | Next        |
| The inspector's tabs slide and can be swiped                                                                            | iPhone                          | In progress |
| In voice mode, the phone button shows on a bot, not in its threads                                                      | Mac and iPhone                  | In progress |
| An agent can see which app, version, build and device a message or post came from                                       | Server and all apps             | Planned     |

For the last one: `clients.origin()` names the device but no version, says nothing for a message that arrives during a turn, and a post in the feed carries neither. A bug report should bring all of it along without anyone having to ask: the app and its build, the server it is connected to and that server's build.
