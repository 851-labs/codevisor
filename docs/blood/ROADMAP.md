# Blood roadmap

The order of the work that moves Codevisor to Blood. Work with an outside deadline comes first, wherever it lives.

## With a deadline

### Move Daytona sandboxes to Daytona v2

**Status:** done for Linux and Macs on Daytona Cloud since December 31. No sandbox in Codevisor Cloud's records is on v0 any more. What is left is below.

Daytona shuts down v0 containers on January 7 for Tier 1 accounts, and on January 21 for Tier 3 accounts and startup credits. [`daytona-cloud.ts`](../../packages/sandboxes/src/daytona-cloud.ts) picks the version by the sandbox's ID: v2 IDs start with `sbx_`. How Codevisor moves a sandbox is in the [cloud's README](../../apps/cloud/README.md#daytona).

**Still open**

- **Stop asking v0 about Daytona Cloud accounts, after January 21.** Listing sandboxes asks both versions, and fails if v0 stops answering at all. A snapshot that Daytona hasn't copied to v2 still starts on v0, and moves once that sandbox is paused. A profile with the default size takes the v0 snapshot's size. Remove these together with the move itself.
- **Windows stays on v0.** Daytona v2 can't create Windows sandboxes yet, and Daytona's docs don't say whether v0 Windows stops on the same dates. Move it when v2 has it.
- **Self-hosted Daytona stays on v0.** It only has the v0 API, so the v0 client stays for it.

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
