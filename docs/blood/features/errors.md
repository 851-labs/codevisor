# Crash and error reports

Owned by client-errors. The switch is **Settings → General → Send crash and error reports**. Analytics has its own switch.

## Left

- [x] (S) Explain in General that the two privacy choices apply to every computer on my account.
- [x] (L) Keep my choice on all my machines. An older copy of my settings must never switch reporting back on.
- [ ] (L) When I allow reports, tell Codevisor about unexpected errors while I work, without sending my chats, names, paths, addresses or credentials. (everything is built and tried. Waits for the owner of the releases to decide whether people are asked)
- [x] (M) On Mac, include my update channel, system version and graphics hardware.
- [x] (L) If the app crashes on my Mac, send a readable trace the next time I start it, including crashes in native code.
- [x] (M) On Linux ARM64, show where the installed app crashed or stopped responding.
- [x] (M) On Mac, show support where a window stopped responding for five seconds. Leave an idle window alone.
- [x] (M) Tell support whether my saved data was damaged. When its folder is away or the whole file is damaged, nobody can read whether I allowed reports, so nothing is sent.
- [x] (M) Go on when a part of my saved data is damaged, and start with a new file when all of it is. Keep what was damaged.
- [x] (M) Say on one card that nothing can be saved while the disk is full, and save all of it once there is room.
- [ ] (S) Try the crash reports of the Windows app on Arm64 and with a real graphics card.
- [x] (M) Send a crash also if I install an update before I open the app again. It names its own version and the places in that build. Their functions are in its package.
- [x] (S) Report an update that didn’t start and gave its place back.
- [ ] (S) After a crash, hang or failed start in the installed app, let support see readable functions and both versions in Sentry. (a trial report was readable in Sentry. Waits until the client may report)

## The first real report

One crash of the client and two errors of the server were sent on 2 January 2027, with the environment `trial` and the release `0.0.0-trial`, so that nobody takes them for real ones. Sentry stored no IP address, no user and nothing private, and the functions are readable. It did store the town that the first two came from. The third brought its own place, and no town was stored.

`IS_PRODUCTION_OPEN` stays closed until it is decided whether people are asked about reports. Whoever opens it changes the last line of the test beside it. Send another real report only with the owner's word, and with the same environment and release.

## What the server sends

An error of an agent can quote anything: the chat, a name, a host, a key. A list of patterns can't know all of that. So free text never leaves. `apps/server-blood/telemetry/known_words.blood` has the words that may: names of system errors, types of errors of the providers, a few phrases, a status and an exit code. Of a text without any of them `other` is sent. Routes only have words of our API, tags only what we wrote, and frames only our own functions and files.

The TypeScript server and the Mac app keep the same rule, in `known-words.ts` and `DiagnosticsWords.swift`. A report of the Mac app names the file and the function that made it, in place of its title. All of them tell Sentry not to keep the IP address (`infer_ip: never`). They also send a place that says `not recorded`, because Sentry otherwise stores the town. [REPORT-FIELDS.md](../REPORT-FIELDS.md) has every field.

`node packages/blood/scripts/try-server-reports.mjs` lets a made-up agent fail with everything private in one sentence, and looks for it in what arrives. `--app FOLDER` takes a packaged server. `Build the Blood app` does that every day.

## Consent

The client reports to the project of the Swift app and the server, with the tag `runtime:client`. One switch in the code opens that way: `IS_PRODUCTION_OPEN` in `apps/client/errors/live/delivery.blood`. It is closed until the owner of the releases has seen and sent the first report. Don't infer it from a version, a channel or the server in a package. Trials have all of those, and trials of the server once reached the real project that way.

Swift reads `shareCrashReports` before starting Sentry. It checks again before sending, closes the SDK on opt-out and removes its Diagnostics cache. See `AppRuntime.swift`, `DiagnosticsClient.swift` and `DiagnosticsPrivacyFilter.swift`. The setting follows the account. In Blood it belongs to the settings object in client.sqlite and the synced settings list.

A missing or unreadable store must leave the reporter off. The default value displayed while loading cannot grant consent. A local opt-out must stop recording immediately, cancel pending sends and purge the file even when the save fails. A synced opt-out has the same effect. The profile worker reads both Swift switches from the same settings row before reporting is eligible. Changing `shareAnalytics` never authorizes crash reports, and changing `shareCrashReports` preserves the separate usage choice. Swift defaults a missing field to on. Blood leaves it off because there is no saved choice to authorize sharing. The profile worker clears pending reports on a missing, unreadable or disabled choice and before writing an opt-out, including on launches without the trial option. Saving patches just the selected field and preserves unrelated choices. `Preferences.may_report()` requires a confirmed on value. A failed save keeps the gate closed. Before the worker writes an opt-out to SQLite it clears the pending report and creates an empty `reports-off` marker. If SQLite refuses the change or the app exits before commit, the marker overrides the stale on value at the next launch. A confirmed save clears it. If both stores refuse writes the app can only enforce the choice for the current session. Account sync and production transport still need integration.

General uses Swift’s two switch titles and order. The sample starts with both switches off, as in the Swift pictures. The footer lists the excluded content and says that the choice is for every computer on the account.

Tried with two servers: a yes reached both, a no given on the second one while the first client was closed won over the older yes of that client at its next start, and was passed on to the first server.

Swift’s `PrivacySettingsSync.swift` gives an inherited on choice the oldest timestamp so an existing opt-out wins. `ErrorReporter.swift` suppresses a repeated error, keeps at most three entries and dismisses errors after ten seconds. `ReportedError.swift` separates expected interruptions from failures. `Diagnostics.swift` names the storage, terminal and relaunch errors. The Swift SDK disables automatic hang tracking. Blood adds a five-second window check to diagnose stalls without collecting input.

## Optional features

Freeze the six Swift feature choices with the last actions. The pending file holds a number from 0 to 63. Bits from low to high stand for Connected Agents, Developer Mode, Feed, iOS Distribution, the Sentry plugin and Voice. Older records default to zero. A higher bit invalidates the report. Build the sorted `feature_flags` and individual `flag_` tags from this list alone, never from a saved or synced key. The recording uses this window’s choices. Account-wide updates still depend on settings sync.

On Linux, a scratch profile enabled Developer Mode and Feed and included an unknown key. The recording held 6. Turning both choices off before restart still produced exactly those two names on the crash. The unknown key stayed local.

## Repeated errors and terminal opens

Each fixed failure category gets one attempt per reporting session. A repeat cannot replace another failure waiting to be sent. The window keeps one trace per category in memory and releases it after handing it to the worker. Turning off sharing drops the queue. Never compare messages to decide whether two failures are alike.

Only a failed request to create or replace a terminal can produce `TerminalOpenFailed`. A missing working folder, an unreadable reply or a server error qualifies. A 4xx refusal, disconnect, interrupted request, resumed session or a shell that already started and then exited does not. Only the pane still waiting for that request accepts the answer. The report never includes the path, session, server message or terminal text.

On Linux a scratch workspace without a checkout produced one report after opening a terminal and trying again twice. With sharing disabled the same sequence produced no request or pending file. A separate shell that started and exited produced no report.

## Failed writes

A local write failure is different from a refusal. Only a supported local preference that fails to persist, or a failure to save onboarding, can trigger this report. Reject unsupported choices, system refusals and errors saving consent. Never forward the reason or the setting. If opening the profile fails, consent is unknown and reporting stays off.

During a reporting session the window captures one write failure trace in memory and leaves the crash file free. The worker sends it to the trial receiver after checking for revocation. It drops a failed attempt because the store itself may be unavailable. Repeated write failures do not produce more events in that session. The user can retry the failed save independently.
On Linux, two rejected database writes in a scratch profile produced one report. A native crash in the same process produced a second readable report at restart. Neither contained the database error. Repeating the write with sharing disabled produced no request or pending file.

## What can travel

- Use fixed action names and failure types. Never pass a message, key press, URL, log line, request, thread name, file, memory dump, user or machine identifier to the reporter. Swift also disables automatic breadcrumbs, tracing, network capture, logging and default personal information.
- For sync changes, keep only the local or remote origin and one of the 15 event kinds in Swift’s `DiagnosticsClient.allowedSyncEventKinds`. A live navigation session change counts as a session update. Ignore the initial snapshot, unknown kinds, output and authentication events. The recorder takes one numeric code per step and never receives the event body.
- Keep at most eight actions and 64 frames, innermost first locally. Resolve frame numbers against the matching binary and reverse them for Sentry. Never trust symbols supplied by the pending file. Discard unknown builds.
- The appcast writer takes version, build and channel. Use the short version in the client release, the decimal build in dist and alpha or stable in update_channel. Keep the system version numeric and the graphics vendor from a fixed list. Never send the raw driver description.
- Only a distributed release may use production. The trial transport can connect only to loopback. Samples, tests and development runs must never open production transport.

## Checking it

Run `./b test apps/client/errors/live apps/client/profile --live`. The socket test uses a made-up build, a temporary pending file and a local listener. A failed send leaves the file for a retry. Success removes it. Opt-out removes it without contacting the listener.

The server builds its release as `codevisor-server@<version>` in `apps/server-blood/telemetry/events.blood`. Its trap reader takes the function and source location from the log. The client must never forward those log lines, even for a trap.

Before enabling production, check a real trap, native fault and blocked window in each distributed binary against a scratch collector. Check the crash build across an update and inspect the received frames, breadcrumbs and metadata. The first production event is a separate manual check by the release owner.

## Windows rollback and the last process exit

Use one fixed local log format for the Windows launcher observing either server, including a TypeScript rollback. A final line for a Windows access violation looks like this.

```json
{ "event": "exit", "build": 42, "elapsedMs": 1200, "exitCode": 3221225477 }
```

Use a fixed event name, numeric build from the launched manifest and elapsed milliseconds from a monotonic clock. Read the exit code after the process handle is signaled. Store it as an unsigned DWORD. Even 259 can be a final exit code. A missing final line means the observer could not record an outcome. Never infer success or a crash from it.

Keep the line local. Omit identifiers, wall time, paths, arguments, free text and memory. No minidump or transmission. Respect opt-out. A startup error or an existing Blood trap with frames takes precedence. The line never generates a second event.

## Trial recorder

The live adapter provides `client.errors.Reports`. Use `note` for named actions and `report` for an unexpected handled failure. Samples provide a silent layer. Native handlers reserve a single private pending file. The first fault wins until the next start. Use `disable` to disarm and remove even a completed record. Normal shutdown discards an empty reservation and leaves a completed report for the next launch.

Linux packages keep the ELF function table by default. The packager strips DWARF debug information. A Linux x86-64 trial using the extracted Debian executable verified native crash and hang replay without a debugger. Under Linux ARM64 emulation, an optimized native test without frame pointers recovered the caller chain on restart for an abort, a segmentation fault and a breakpoint trap. The emulator rejected the thread timer. The installed client and hang check still need ARM64 hardware. For a development executable, use `BLOOD_FLAGS=--symbols ./b client`. Replay reads function names from the running executable for the build that crashed. It filters out its own frames and strips compiler suffixes. The Mac and Linux trap observer watches the runtime's diagnostic stream in memory because a Blood trap exits directly with status 101. Only offsets within the executable enter the record. A five-second one-shot timer samples the window thread while it is marked busy. Leave it disarmed during waits for input.

The first Linux trials used temporary startup hooks for a handled failure, a Blood assertion, a native abort and a deliberate stall. A later test of the extracted Debian package caught a native abort, resolved its frames on restart and removed a pending record on opt-out. It used a scratch profile, synthetic metadata and a loopback listener. The receiver of a trial doesn't establish that a real Sentry project accepts the event.

A scratch server test using a fixture trap produced the expected server version and a readable caller and faulting function. The server includes a source filename and line, uses the build number for dist when available and reads the channel from the release stamp. Unstamped servers stay silent unless a reporter trial supplies both an explicit destination and the diagnostics switch. Such trials use development. Do not copy its frame fields into client reports.

## Package and server versions

Use the short version and decimal build from the Mac bundle. Linux and Windows keep the same two package arguments beside the executable in `report-build.json`. This file cannot turn on delivery or select an endpoint. Neither can signing the app. A package trial still needs the explicit loopback option, a separate profile and a saved choice.

The local startup health response supplies `server_version`. Only a canonical three-part numeric version is accepted. The recorder keeps it as one integer alongside the captured frames, so a newer server cannot change a previous crash. A missing reply or a development suffix yields `unknown`. Do not assume the server matches the client. A startup screen for a server failure, upgrade failure or setup failure can send one in-memory trace after consent. It omits the underlying message. Ordinary startup progress and a slow server do not trigger it. An unreadable profile cannot authorize a report. A failure before the profile loads remains outside this recorder.

In the extracted Linux package, a synthetic client version of 1.2.3 and build 456 overrode deliberately incorrect trial fields. The receiver saw server 2.4.6 on both a native abort and a window hang. Starting without a running server produced `ServerStartFailed` with the server version unknown. The trace shows the client detecting the failure. A server crash needs its own report. The Mac and Windows packaging fields have fixture checks only. Their runtime traces still need native trials.

## Trying a package

```sh
./b package --version 1.2.3 --build 456
node packages/blood/scripts/try-reports.mjs PROGRAM --keep first-report.envelope
```

`PROGRAM` is the client in the package. Four people who don't exist start it beside each other, each in a home folder of their own. It breaks on purpose: a Blood trap, a native crash, and a window that hangs. At the next start the script, which is also the receiver, refuses the report once and takes it then. It compares every header, name and value with a list of what may be in there, and looks for the names, paths and keys that it gave to these people. The fourth one switches reports off after the crash, and nothing may come. `Build the Blood app` does this with the packages for Linux, Mac and Windows.

`--keep` writes the whole request with the native crash, byte for byte: the head of HTTP, an empty line, and the envelope. The compiler puts short functions of Blood into others, so a trap may only name `client.main`. The function in C that crashes and hangs stays by itself, and the script wants to see it. Each frame has its place in the program too, which the symbols of that build turn into a line.

`CODEVISOR_REPORT_TRIAL` chooses the listener. Only the installed app and a start with `--client-data` read it. It can name a port of this computer and nothing else, and while it is set nothing goes anywhere else, also if its words make no sense.

```json
{ "port": 38917, "breaks": "NativeCrash" }
```

`breaks` is `BloodTrap`, `NativeCrash`, `WindowHang` or missing. A client without a package also needs `"build": { "number": 456, "version": "1.2.3" }`. Start with a saved true switch in the scratch profile.

The package says its version and build, and the client knows its system. At capture the recorder keeps the version of the system, a code for the graphics hardware (AMD, Intel, NVIDIA, Apple, software or unknown) and whether the person takes Alpha updates. The name of the adapter and the rest of the kernel's version never enter the record. Trial events say `development`.

On Windows the reports go through WinHTTP (`packages/blood/https/windows`), which needs no library beside the app.

A guard that watches the first start after an update owns its crashes. So the recorder begins when that start has worked.

The profile update opens the gate. Before opening a connection, the worker moves the previous crash to a retry file and tells the window it can arm capture again. It keeps the two newest completed records in `trial-report.retry` and `trial-report.older`. A third completed record replaces the oldest on restart. The current launch has its own reservation. Failed sends retry after five seconds, doubling the delay up to 160 seconds. The window times drawing, input and turns separately so its ordinary idle wait does not count as a hang. Turning the switch off cancels the retry wait and purges the current file and both queued files. Replay checks that the same record is still present before posting. A request that already left the process cannot be recalled.

For a Linux hang check, give a headless client a full stdout pipe and a short `--bench` script. Keep the read end open. Let the client block writing its result, wait for a completed record, then drain the pipe. A scratch run reported `WindowHang` on restart with `client.App.run_turn`, `std.write_stdio` and `std.write_posix_all`. The control run waited ten seconds with no stalled work and left no report.

Optimized Linux packages can omit frame pointers. The native recorder takes the trace with `libgcc_s.so.1`, which every Linux has, and resolves its functions before arming. Without that library it falls back to frame pointers, which can yield an empty trace. This does not cover a manually copied binary.
