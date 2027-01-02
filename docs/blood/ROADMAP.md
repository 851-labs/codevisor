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

1. **Server on every platform.** _In progress._ It starts, runs chats and updates on the Mac, Linux, in a cloud sandbox and on Windows. Client and server use the same Blood version. On Linux it passes all the checks it shares with the TypeScript server. What is left: the last ones on Windows, a start with the data of a heavy user, and many chats at once.
2. **New client.** _In progress._ It runs in a window on the Mac, Linux and Windows. Files, changes, the editor, terminals, bots, skills and an open chat work with a real server: you can send, follow the answer and stop it. Every area in [features](features/README.md) but bot calls has someone building it, and each is somewhere between begun and finished. An area is done when it looks and behaves like today's Swift app, with every feature it has. Each pull request shows the two side by side.
3. **Icons.** _In progress._ Every SF Symbol the apps use has a drawing of ours in [`design/icons`](../../design/icons), and the new client uses them. What is left: redrawing the weak ones, replacing the hands by clearer signs, and the iPhone app.
4. **Update path.** _In progress._ The last Swift version can cross to the real Blood client and server and go back, as in [UPDATE-PATH.md](UPDATE-PATH.md). Rehearsals lost nothing, people stay signed in, and servers cross on Linux and Windows too. Chats go on in the middle in both directions, also from data folders that versions since July left, tried with the real Codex and the real Claude Code. What is left: what [the client doesn't do yet](UPDATE-PATH.md#what-the-client-doesnt-do-yet), and notarization. The Swift app contains the code, and nothing turns it on yet.
5. **Error reports.** _In progress._ The Blood client reports crashes and errors to Sentry as the Swift app does: release and channel, readable stack traces for Mac, Linux and Windows, what happened before, nothing private, and off when someone turned it off. The Blood server already sends errors, so check that its traces are readable and its releases match, and that our own trials don't count as people's errors. Has to work before Alpha switches, because that is when we need it most.
6. **Look and feel.** _In progress._ Pictures of every screen of the Swift app are the reference for the new one. How it should feel, how fast it answers and what is left is in [FEEL.md](FEEL.md).
7. **Code quality.** _In progress._ `./b style` refuses states without a name. The client has none. The server's old ones are in [`known.txt`](../../packages/blood/tools/style/hidden/known.txt), which only gets shorter.
8. **Switch Alpha.** Only after someone has said yes to it.
9. **CI.** Shorter and simpler, once only Blood is left to build.
10. **Computer Use in Blood.** After the switch. On a Mac, reading other apps and operating them is still Swift, 4,800 lines that both apps share until then, so that agents get the same answers from both: `packages/swift/ComputerUse`. The client sees none of it. It asks one C function, `cv_mac_host_call`, behind the service `mac_host.Native`. What replaces it has to pass the tests of that package and the trials in [computer-use.md](features/computer-use.md).

11. **An echo canceller of our own.** After what people see every day, as calls are still behind a switch. With a combined sound device as the default, such as a multi-output device, nobody can call on a Mac in the new client. Today's app can, because WebRTC brings its own canceller. So far the call says it and opens Sound in System Settings.

    While a combined device is the default speaker or microphone, macOS makes `VoiceProcessingIO` useless from the moment it is made: every property answers -10863, and its start -10875. Tried on macOS 26.6, each without success:

    - set the real microphone and speaker on it, in either order, in the global and in each own scope, or only one of them
    - let it start and fail first, and set them then
    - ask it to bypass its voice processing
    - `AUAudioUnit` with `setDeviceID`, and `AVAudioEngine` with voice processing
    - a multi-output device as well as an aggregate one, also with a single device inside

    It works when the real device is the system's default while the unit is made, and stays so afterwards. That took the default away for about two seconds on a virtual Mac. We don't do that: an app doesn't change the sound of the whole Mac, and after a crash it would stay changed. An echo canceller in the native channel needs nothing from the system, and would also serve a Linux without one.

## What a newer Miso has

The engine (`ui`, `abi`, `dev_tools`) is Miso's of January 1, at `96c97569`. The kit, Markdown, the transcript, charts, text and terminal are ours since `b1c3fa98`. Miso has moved packages since, and a trial to take all of it gave about 70 conflicts, which would stop everybody who works on the look. After the switch, take single changes instead, each with its tests: Miso's pull request is in brackets. Nobody has compared yet whether ours already does the same.

| Part      | What we would gain                                                                                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Speed     | Markdown without copying text, which takes 565 KB instead of 1.4 MB for 150 KB with other letters than ASCII (#746). Diffs whose layout and painting only cost what is in sight (#712)                       |
| Terminal  | Resizing 1,000 rows of history takes 41 KB instead of 6 MB when the lines still fit (#690). A shell's last output comes before its end, also when another terminal falls behind (#705)                       |
| Glass     | Tabs that fade into what is behind them where they go on past an end (#201). The inspector's tabs slide under the glass buttons as it closes (#652)                                                          |
| Motion    | Side panes that turn around halfway with a spring (#194). Digits and badges that roll as in SwiftUI (#215, #162). Callouts that keep their round corners while they open and close (#181)                    |
| Lists     | Rows take a drag where they are seen while they move (#688). No covered rows when a folder closes around one that is closing (#774). The thumb of a sidebar reaches the bottom at the end of its list (#283) |
| Pictures  | One that loads late fades in (#197). The engine can do it already, see `fades` in `packages/blood/ui/picture.blood`, and no view of ours asks for it                                                         |
| VoiceOver | Says Expand, Collapse and selected (#243)                                                                                                                                                                    |
| Video     | A paused video shows the frame that somebody looks for, also when it comes late (#715)                                                                                                                       |

## Requests for today's apps

Small things that come up while the Swift apps are still the ones people use. Each one is fixed there and noted in [features](features/README.md), so that the Blood client does it from the start.

| Request                                                                                                                 | Where                           | Status      |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ----------- |
| The feed's composer sometimes moves the cursor to the start while someone types                                         | Mac and iPhone, seen in 0.1.121 | On main     |
| The feed's Post button shows a spinner while it sends, and the composer uses the current sheet style with round buttons | Mac and iPhone                  | On main     |
| New Post looks like X's compose window instead of a box in a box                                                        | Mac and iPhone                  | In progress |
| The inspector's tabs slide and can be swiped                                                                            | iPhone                          | On main     |
| In voice mode, the phone button shows on a bot, not in its threads                                                      | Mac and iPhone                  | On main     |
| An agent can see which app, version, build and device a message or post came from                                       | Server and all apps             | Planned     |

For the last one: `clients.origin()` names the device but no version, says nothing for a message that arrives during a turn, and a post in the feed carries neither. A bug report should bring all of it along without anyone having to ask: the app and its build, the server it is connected to and that server's build.
