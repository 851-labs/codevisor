# Blood roadmap

The order of the work that moves Codevisor to Blood. Work with an outside deadline comes first, wherever it lives.

## With a deadline

### Move Daytona sandboxes to Daytona v2

**Status:** in progress since December 31. New Linux sandboxes run on v2, and existing ones move there. **Must be live before January 7, 2027.**

Daytona shuts down v0 containers on January 7 for Tier 1 accounts, and on January 21 for Tier 3 accounts and startup credits. People connect their own Daytona accounts, so the earlier date counts for everyone, whichever tier we have.

**Where we are.** On Daytona Cloud, new Linux sandboxes and all Macs use v2. [`daytona-cloud.ts`](../../packages/sandboxes/src/daytona-cloud.ts) picks the version by the sandbox's ID: v2 IDs start with `sbx_`, and everything else stays on v0. Three things still use v0:

- Linux sandboxes created before the switch, until Codevisor has moved them.
- Windows. Daytona v2 can't create Windows sandboxes yet, and its docs don't say whether v0 Windows stops on the same dates.
- Self-hosted Daytona, which only has the v0 API.

**Where it ships.** Codevisor Cloud creates and pauses Daytona sandboxes, through `packages/sandboxes`. That code stays TypeScript, so this ships with a cloud deploy and doesn't wait for the Blood server. The Blood server leaves Daytona to the cloud and keeps no copy of its fields.

**What v2 does differently**

- A sandbox can run for 24 hours at most on the Starter plan, or less if the organization sets a cap. Ours are persistent and stop at the limit instead of being deleted. The cloud renews the limit while a sandbox works, and waking sets it again.
- Building an image needs write access to Images, which our setup text never asked for. A key without it starts from Daytona's own Linux image, and the setup log says so. With a custom image, the app says which access to add.
- v0 snapshots become images with the same name and no size. The profile sets the size. While the profile has the default size, the v0 snapshot's size is used for as long as v0 answers. A snapshot that Daytona hasn't copied yet still starts on v0, and the setup log says so.
- A new image takes a few seconds to reach another region. Creation waits for it.
- An image can't be deleted while a sandbox uses it, so a paused sandbox keeps its image.

**Steps**

1. ~~Check our shutdown date, whether Windows stops too, and which paused sandboxes exist on v0.~~ Done. Daytona's docs leave the Windows date open.
2. ~~Create new Linux sandboxes on v2: image and setup commands, snapshots, CPU, memory and disk, labels, logs.~~ Done.
3. ~~Keep the pause behavior.~~ Done.
4. ~~Tell people whose API key lacks access to v2 what to change, and correct the setup text.~~ Done.
5. ~~Preserve paused work.~~ Done. Codevisor moves paused sandboxes by itself, one at a time for each person, and moves one first when someone wakes it. It starts the original, lists every file in Codevisor's home with its hash, and pauses it again. Daytona archives and imports it, and the copy has to match the list exactly. `move` in the sandbox's record names the step, so another server can continue at any point. The original is deleted after the first successful wake on v2. Imports don't carry volumes, secrets, preview addresses or memory. Codevisor uses none of them.
6. ~~Keep reading v0 until no record points to it.~~ Done. A sandbox that can't be moved shows the reason in the app, still wakes on v0, and says that its work has to be pushed before the date. Codevisor tries again every hour.
7. After the last shutdown date, stop asking v0 about Daytona Cloud accounts. Listing sandboxes still asks both versions, and fails if v0 stops answering at all. Keep the v0 client for self-hosted Daytona, and for Windows until v2 has it.

**Done when** a new Linux sandbox starts, pauses, wakes and is deleted on v2 with a real account, a sandbox paused on v0 wakes on v2 with uncommitted and unpushed work intact, and an account without v2 access gets a clear message.

Daytona's guide: [Migrate from Daytona v0](https://www.daytona.com/docs/migrate-from-v0).

## In order

Where each part stands on December 31. Several run at the same time, and the order says what comes first when they compete.

1. **Server on every platform.** _In progress._ It starts, runs chats and updates on the Mac, Linux, in a cloud sandbox and on Windows. What is left: the shared checks still fail on Linux in places, Windows needs more real use, and the server has to move to the client's Blood version.
2. **New client.** _In progress._ The foundation, files, changes and the editor are in. It runs without a screen on all three systems, and in a window on the Mac, Wayland, X11 and Windows. Next is the first complete path: the sidebar, an open chat, a streaming answer and sending a message to a real server. Then one owner for each area in [features](features/README.md).
3. **Icons.** _In progress._ Every SF Symbol the apps use has a drawing of ours in [`design/icons`](../../design/icons). What is left: redrawing the weak ones, and using the set in the new client.
4. **Update path.** _In progress._ The last Swift version can cross to Blood and go back, as in [UPDATE-PATH.md](UPDATE-PATH.md). Rehearsals lost nothing. What is left: proof that people stay signed in, and the same rehearsal on Linux and Windows. The Swift app contains the code, and nothing turns it on yet.
5. **Error reports.** _Next._ The Blood client reports crashes and errors to Sentry as the Swift app does: release and channel, readable stack traces for Mac, Linux and Windows, what happened before, nothing private, and off when someone turned it off. The Blood server already sends errors, so check that its traces are readable and its releases match, and that our own trials don't count as people's errors. Has to work before Alpha switches, because that is when we need it most.
6. **Look and feel.** Compare every screen with the Swift app, and measure how fast it responds.
7. **Code quality.** Explicit states everywhere, enforced by a check.
8. **Switch Alpha.** Only after someone has said yes to it.
9. **CI.** Shorter and simpler, once only Blood is left to build.

## Requests for today's apps

Small things that come up while the Swift apps are still the ones people use. Each one is fixed there and noted in [features](features/README.md), so that the Blood client does it from the start.

| Request                                                                                                                 | Where                           | Status      |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ----------- |
| The feed's composer sometimes moves the cursor to the start while someone types                                         | Mac and iPhone, seen in 0.1.121 | In progress |
| The feed's Post button shows a spinner while it sends, and the composer uses the current sheet style with round buttons | Mac and iPhone                  | In progress |
| The inspector's tabs slide and can be swiped                                                                            | iPhone                          | On main     |
| In voice mode, the phone button shows on a bot, not in its threads                                                      | Mac and iPhone                  | On main     |
| An agent can see which app, version, build and device a message or post came from                                       | Server and all apps             | Planned     |

For the last one: `clients.origin()` names the device but no version, says nothing for a message that arrives during a turn, and a post in the feed carries neither. A bug report should bring all of it along without anyone having to ask: the app and its build, the server it is connected to and that server's build.
