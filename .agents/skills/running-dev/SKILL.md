---
name: running-dev
description: Use when starting, restarting, stopping, or building Codevisor locally - the dev server, the macOS dev app, the iOS simulator app, the website, or the mascot playground. Use when asked to run, launch, build, compile, or check that an app builds; before reaching for xcodebuild, simctl, or bun install; when starting or choosing the iOS simulator; and when a dev runner looks hung, exits early, or will not start.
---

# Running Codevisor in development

Run everything from the worktree root through the repo's scripts. They install
locked dependencies, fetch the pinned native artifacts, call `xcodebuild`,
sign, start the servers, and launch the apps. Do not run `xcodebuild`, the
server, or the Ghostty build scripts yourself, and do not create or boot
simulators by hand.

## Pick a command

| Goal                                                  | Command                                    | Needs first                                      |
| ----------------------------------------------------- | ------------------------------------------ | ------------------------------------------------ |
| macOS app and its dev server                          | `bun run dev`                              | nothing                                          |
| macOS app and the iOS app, signed into one account    | `bun run dev:ios`                          | nothing                                          |
| macOS app and a Linux container as the remote machine | `bun run dev:linux`                        | Apple's `container`, OrbStack, or Docker Desktop |
| Check that an app compiles, no launch                 | `bun run build:macos`, `bun run build:ios` | nothing                                          |
| Website only                                          | `bun run dev:web`                          | nothing                                          |
| Bot mascot package in a browser                       | `bun run dev:mascot-playground`            | nothing                                          |

`bun run dev` is the everyday command. Use `dev:ios` when the change touches
the iOS app or something you check from a second device; it starts this
worktree's iOS simulator itself, or reuses the one already running, and
leaves it running when it stops (see [iOS simulator](#ios-simulator)). Use
`dev:linux` only when
the change touches the Linux server, sandboxes, or containers; see
[The Linux container](#the-linux-container-devlinux). None of them starts a
container unless it is `dev:linux`.

## Before you start

- **Node on PATH.** The runner starts the server with `node` (the version in
  `.node-version`). Check `command -v node`. Some agent shells have none: on
  Homebrew, Node is keg-only, so prefix the command with
  `PATH="/opt/homebrew/opt/node@24/bin:$PATH"`. Without Node the app builds,
  then the server dies with `'better-sqlite3' is not yet supported in Bun` and
  the runner exits. The same prefix fixes a commit hook that fails with
  `Cannot use test outside of the test runner`.
- **Longest background timeout.** Start the dev runner as a background task
  with your harness's longest timeout (Claude Code: `run_in_background` with
  `timeout: 7200000`; the default is 30 minutes). When the limit is reached
  the harness kills the task and the runner takes the app and servers down
  with it. Restart it when that happens, and say so in your report. The iOS
  simulator is not part of the task and stays up; see
  [iOS simulator](#ios-simulator).
- **One runner per worktree.** Keep at most one dev runner and one simulator
  per worktree. A second one fails with "A Codevisor development runner
  is already active". Reuse a matching instance you started; report one you
  did not.

## Start it and wait until it is ready

The output is tens of thousands of lines of raw `xcodebuild` log, so send it
to a file and search the file. The usual start for a macOS change:

```sh
mkdir -p tmp && bun run dev > tmp/dev.log 2>&1
```

Then wait for a ready or failure line in a second background task:

```sh
until grep -qE "Codevisor dev is ready|xcodebuild failed|exited with code|exited unexpectedly|already active" tmp/dev.log; do sleep 5; done
grep -E "^macOS dev signing:|^Reusing the existing signed macOS app" tmp/dev.log
grep -E "is listening on|Linux container|iOS is running|Codevisor dev is ready|error:|xcodebuild failed|exited" tmp/dev.log | tail
```

The runner prints these lines, in this order:

1. `dev:ios` only, before anything else: the simulator. Either the
   simulator's startup lines and ready block followed by
   `Started this worktree's simulator.`, or a single
   `Reusing this worktree's simulator: <device>, <runtime> (<udid>).` line.
2. A banner with this instance's addresses: `server:` (the dev server),
   `www:`, `cloud:`, `data:`, `worktrees:`, `icon:`, `targets:`, and for
   `dev:linux` also `viacloud:` (Dev Cloud).
3. `Building the bundled plugins the dev server launches: <plugins>`, turbo's
   summary, then `Bundled plugins are built (<seconds>).` They build next to
   the server's and the cloud's builds, so these lines can interleave with
   theirs and with the next one.
   See [Bundled plugins](#bundled-plugins).
4. `Cloud dev database is listening on 127.0.0.1:<port>`: this worktree's
   Postgres for the dev cloud, migrated just before.
5. `Codevisor dev server is listening on http://127.0.0.1:<port>`.
6. `dev:linux` only: `Dev Cloud (<worktree>) is running in its Linux container.`
7. `dev:ios` only: `Codevisor iOS is running on <simulator> against the dev cloud:`.
8. `Codevisor dev is ready: <what started>.` The Mac app was opened just
   before this line. Nothing is printed when its window appears, so confirm
   the process with
   `pgrep -fl "$PWD/tmp/build/macos/.*Contents/MacOS/Codevisor"`, and its
   window with the window list in the `driving-dev-apps` skill.

After that the log keeps filling with server and harness-inspection messages;
they are not errors in your change.

Failure lines:

- `The simulator did not start` (`dev:ios`): the simulator failed before
  anything was built; the simulator's lines just above say why, and its full
  log is `tmp/runtime/ios-simulator.log`.
- `xcodebuild failed (code 65)`: a compile error. Find it with
  `grep -n "error:" tmp/dev.log`.
- `error: script "dev" exited with code 1` (or `dev:ios`, `dev:linux`): the
  runner stopped; the reason is a few lines above.
- `dev:linux runs its remote machine in a Linux container and found no
container engine`: install or start one of the engines it names; see
  [The Linux container](#the-linux-container-devlinux).
- `.../node_modules/.bin/turbo failed (code 1)`: a bundled plugin did not
  compile; the TypeScript errors are just above.
- `Codevisor server exited unexpectedly`: usually no Node on PATH.
- `Cloud dev database unavailable (...)` or `Cloud dev database migrations
failed (...)`: the dev cloud then reports itself unavailable and the apps
  run without it. The database's own log is `tmp/runtime/postgres.log`.
- `Unknown development runner argument`: the runners take only
  `--reuse-macos-build`. There is no `--help`, and the old `--no-ios`,
  `--containers`, `--no-containers`, and `--container-engine` flags are gone.

### How long it takes

A first run in a fresh worktree does a full Xcode build, which measured
from 3 to 10 minutes on a 14-core Mac depending on how busy it was. Later
runs in the same worktree only rebuild what changed. `build:macos` and
`build:ios` pay the same first-run cost. When another worktree on this Mac
has already built the same code, most of that build is replayed from the
shared compilation cache instead (see
[Shared artifacts and disk](#shared-artifacts-and-disk)): on a lightly
loaded Mac a fresh worktree's Mac build took 92 s instead of 125 s, and its
iOS build 56 s instead of 190 s.

The Rust networking library is normally not part of that cost: every
worktree whose networking inputs match reuses one build per machine (see
[Shared artifacts and disk](#shared-artifacts-and-disk)), and the log says
so:

```
codevisor-net build:swift 10b9eff5159cdbb6: reusing the shared build
```

When no worktree on this Mac has built those inputs yet, the run compiles
the library for five Apple targets first, which measured 7 to 13 more
minutes. It prints a headline per target and a line every 20 seconds while
it works:

```
codevisor-net build:swift 10b9eff5159cdbb6: no shared build yet
==> Compiling for aarch64-apple-ios (3 of 5)
    Compiling for aarch64-apple-ios (3 of 5): 212 crates so far, 1m 40s
```

When another worktree is already building the same inputs, the run waits
for it instead of building a second copy, and prints
`another worktree is using it; waiting (1m 20s)` every 20 seconds until it
can reuse the result.

Before the ready lines appear, tell slow from stuck by checking whether the
build is still writing files:

```sh
find packages/net/target tmp/build -type f -mmin -2 2>/dev/null | head -3
```

Any output means it is working; leave it alone. `stat -f %Sm tmp/dev.log`
shows when the log last grew. When neither has changed for five minutes, stop
the runner, start it again, and report what the log's last lines were. The
check covers compiling only: the first run on a machine also downloads the
pinned artifacts into `~/.codevisor-development/artifacts/`, which it does
not see. Once the app is ready, a quiet log is normal.

## Flags

`--reuse-macos-build` is the only flag, and all three runners take it. It
relaunches the existing signed Mac app without building it; see
[Restart and stop](#restart-and-stop). The runners reject anything else,
including `xcodebuild` arguments; only `build:macos` and `build:ios` forward
those.

## macOS development signing

The dev runners use a valid Apple Development identity when available.
Otherwise they create a self-signed identity once per macOS user and reuse
it across worktrees. Xcode signs nested code ad hoc and the runner signs
the outer Mac app with the local key. This leaves iOS signing unchanged.

The local key lives in a separate, passwordless keychain under
`~/.codevisor-development/signing/`, accessible only to your user. Setup
doesn't add a trusted root or require an Apple account. If setup fails,
the runner stops before launching the app with a different signature.

For builds without an Apple team, Keychain can ask for a password on
each rebuild. These Mac debug builds keep the localhost dev cloud session,
device key, and machine pins in user-only files under
`tmp/.codevisor/data/Client/LocalDevCloud/` by default. Treat them as
secrets. Apple-signed, remote cloud, and iOS sessions stay in Keychain.
An existing worktree may need "Use Development Account" once when
switching stores. Each worktree has its own bundle identifier, so macOS
can ask for privacy permissions in a new one.

To force local signing, run `CODEVISOR_DEV_SIGNING=local bun run dev`.
Use `CODEVISOR_DEV_SIGNING=adhoc bun run dev` to skip signing identities
entirely. Ad hoc builds can prompt again after a rebuild.
`--reuse-macos-build` keeps the existing signature in all modes.

## Signing in

The apps sign into the local dev cloud's development account by themselves
the first time they launch in a fresh instance, so on `dev:ios` the iOS app
lists the Mac's machine, and on `dev:linux` the Mac app lists Dev Cloud,
with no sign-in step. "Fresh" means:

- the Mac app: once per worktree `tmp/`;
- the iOS app: once per simulator device, so a new simulator device (after
  `--stop` or archiving) is signed in again.

After that it is ordinary sign-in: signing out, or deleting the app's data
(Delete app data on macOS, Delete Device Data on iOS), leaves the app signed
out across relaunches, so onboarding and the sign-in screens can be tested
from a clean state. "Use Development Account" signs back in. To have the
runner sign the apps in again, delete `tmp/runtime/sign-in` and restart the
runner. The runner records each offer there; it is not in the app's data, so
the app cannot undo it.

## The Linux container (`dev:linux`)

`dev:linux` runs the second machine, Dev Cloud, as a Linux server in one
container (4 CPUs, 4 GB). It signs into the dev cloud itself, the "already
signed in somewhere else" machine. It uses the first engine that works, in
this order, and prints the one it picked:

1. Apple's `container` (1.x; `brew install container`).
2. Docker, served by OrbStack (`brew install orbstack`) or Docker Desktop.

With none of them it stops with an error that names what to install. It
never runs Dev Cloud as a process on the Mac instead, because that is not
Linux. The first boot in a worktree installs Linux `node_modules` into
`tmp/container`, which takes a few minutes; later boots reuse it. The
container has an empty home folder, so no harness is installed or signed in
there.

With `CODEVISOR_DEV_CONTAINER_DESKTOP=1` the container also runs an Xfce
desktop over VNC (`scripts/dev-container-desktop.sh`), which the macOS app
opens as a Screen Sharing pane and Computer Use drives through AT-SPI. It is
off by default because its packages add a few seconds to every boot.

## Where things are

- **Mac app:** `tmp/build/macos/DerivedData/Build/Products/Debug/Codevisor (<worktree>).app`,
  named `Codevisor (<worktree>)` on screen.
- **iOS app:** `tmp/build/ios/DerivedData/Build/Products/Debug-iphonesimulator/Codevisor.app`.
- **Dev server:** the banner's `server:` address. `curl -s <address>/v1/health`
  answers when it is up. The port is derived from the worktree path; the
  next free one is used when it is taken, and the "is listening on" line has
  the real one.
- **Data and logs:** `tmp/.codevisor/data` (the server's database and data;
  the Mac app's own state, sign-in, and browser profiles are in its `Client`
  folder, which the app's "Delete app data" removes) and
  `tmp/.codevisor/logs/server.log`. With `dev:linux`, Dev Cloud's data is
  under `tmp/remote-cloud`, its Linux workspace under `tmp/container`, and
  its server log in `tmp/container/state/server.log`.
- **Dev cloud:** two processes behind the banner's `cloud:` address, laid out
  like production. The local realtime Worker (`wrangler dev` in
  `apps/realtime`, its Durable Objects in `tmp/.wrangler`) listens on that
  address, serves the realtime paths (`/connect`, inboxes, pushes, relay
  authorization, `/internal/*`), and forwards everything else to the Node
  cloud (`apps/cloud/dist/server.mjs`, rebuilt a few seconds after its sources change and
  restarted by `node --watch`) on a second port derived from the worktree
  (12000-19999). Both log into the runner's output and stop with the runner.
  Its Postgres keeps its data in `tmp/postgres`
  and logs to `tmp/runtime/postgres.log`; the port is derived from the worktree
  path (22000-29999, the next free one when taken). Delete `tmp/postgres` with
  the runner stopped to start the dev cloud from an empty database.
- **Folders agents work in** (worktrees, bots, and no-project chats the dev
  app creates): `~/.codevisor-development/instances/<worktree hash>/codevisor`,
  outside the repo, so an agent there never picks up this repo's `AGENTS.md`.
  A worktree that already has them in `tmp/codevisor` keeps using that
  folder.

Everything else the runners write stays under the worktree's ignored `tmp/`.

### What lives outside `tmp/`, and who removes it

A few things cannot live in the worktree. Each is keyed to the worktree by
the hash of its path, and `~/.codevisor-development/instances/<worktree hash>/repo-root`
records which worktree that is:

- `dev:linux` only: the Dev Cloud container, labelled
  `dev.codevisor.worktree=<worktree hash>`. Every folder it writes to is
  mounted from `tmp/`, but the container's own disk cannot be: Apple's
  `container` keeps it in its one data folder for the whole Mac,
  `~/Library/Application Support/com.apple.container/containers/<name>`
  (2.4 to 3 GB measured), and Docker and OrbStack keep it in their own VM disk. The
  container is started with `--rm`, so that disk is deleted as soon as the
  container stops, and Docker and OrbStack also delete its volumes. The
  `node:22-bookworm` image (about 1 GB) and the Linux bun cache
  (`~/.codevisor-development/artifacts/linux-bun-cache`) are shared by every
  worktree and stay;
- the instance folder above;
- what macOS keeps per app under `~/Library` (Preferences, Caches,
  HTTPStorages, WebKit, Application Support), in the per-user cache and temp
  folders, and in the keychain and privacy permissions, all named
  `com.851labs.Codevisor.Development.<worktree hash>`;
- the simulator device, named `Codevisor Worktree <worktree> (<worktree hash>)`.

They are removed in three ways, so deleting or archiving a worktree needs no
manual cleanup:

- The runner removes its container (and its disk) and stops its app when it
  stops, and it runs outside the process tree of the command that started
  it, so it still does this when that command, or the whole task, is killed
  with `SIGKILL`. A runner that stops because its worktree is gone also
  removes the instance folder and the `~/Library` state.
- The simulator owner runs on its own, detached from the command that
  started it, and deletes its device when it is stopped with
  `bun run ios-simulator --stop` or when the worktree's
  `tmp/runtime/ios-simulator.json` disappears (archiving the worktree deletes
  `tmp/`). If the owner itself is killed, the next simulator start (from
  `bun run ios-simulator` or `dev:ios`) in any worktree deletes the device it
  left behind.
- The Dev Cloud container stops itself when the worktree's `tmp/` is
  deleted, even if no runner is left to remove it, and `--rm` then deletes
  its disk.
- The dev cloud's Postgres, realtime Worker and Node cloud run inside the
  runner's process tree, so they stop with the runner, also when the runner
  is killed. If one is ever left
  running, it exits on its own within about 15 seconds of its `tmp/postgres`
  being deleted, and the next runner start in the worktree stops it first.
  The cloud tests (workerd and Node) start their own Postgres per run under
  `tmp/cloud-test-postgres` and delete it afterwards; a later test run removes
  folders a killed run left behind.
- Every dev runner start, in any worktree, cleans up after worktrees that no
  longer exist: their containers, processes still running from their folder,
  their `~/Library` state, and their instance folder. It prints
  `Cleaned up after the deleted worktree <path>` for each.

## Restart and stop

- **The runner lives as long as the Mac app.** Quitting the app, or a crash,
  stops the runner, the dev server, and Dev Cloud if it runs. Data in `tmp/`
  survives.
- **Pick up a code change:** stop the runner, wait for it to exit, start it
  again. It rebuilds what changed, bundled plugins included.
- **Relaunch without a native change** (after quitting the app, a crash, a
  permission grant that needs the same signed binary, or a server-only
  change): wait for the old runner to exit, then run
  the same runner again with `--reuse-macos-build`, for example
  `bun run dev --reuse-macos-build`. It verifies the app's identity and signature, skips native
  building and signing, and starts the usual services. It does not pick up
  Swift edits, and a missing or mismatched app fails with "Cannot reuse macOS
  build" instead of rebuilding.
- **`dev:ios` still builds the iOS app** with `--reuse-macos-build`; only
  the Mac build is skipped.
- **The dev server is never restarted on its own.** When it is stuck or
  needs new server code, restart the runner.
- **Stop:** stop the background task you started, or send `SIGTERM` to the
  runner, then wait for it to exit. This worktree's runner is the `bun`
  process that `pgrep -fl "$PWD/scripts/dev-owner.mjs"` prints (`kill <pid>`).
  `pgrep` also prints an `sh` line: the small shell that waits for the `bun`
  process, which is the one to signal. Stop the simulator with
  `bun run ios-simulator --stop`, not with `kill`. Cleanup takes a few seconds and
  removes this worktree's app, servers, and container. The same cleanup runs
  when the `bun run` command that started the runner dies, even when the
  whole task is killed with `SIGKILL`.
- Never stop another worktree's instance, and never stop processes by
  pattern (`pkill`, `killall`, `kill $(pgrep …)`): those match every
  worktree's runners and every chat's harness on the machine. `AGENTS.md`
  has the rule and a hook enforces it.

## iOS simulator

This section is the only place the simulator flow is described; other skills
link here.

`bun run dev:ios` handles the simulator: it reuses this worktree's simulator
when one is running (waiting for it if it is still starting) and otherwise
starts one with the default device before it builds. The simulator is a
separate process that outlives the runner, so stopping or restarting
`dev:ios` leaves it booted and only the first run pays for booting it. It
also keeps the iOS app's data and sign-in between runs.

- **Use a specific device or runtime:** start the simulator yourself before
  `dev:ios`, in the foreground (not as a background task):

  ```sh
  bun run ios-simulator --device="iPhone 17" --runtime=27.0
  ```

  It returns once the device is booted, ending with the ready block (exit 0;
  1 means startup failed and the lines above say why). `dev:ios` then reuses
  that device as it is, and says so when it is not the default
  `iPhone 17 Pro`. To go back to the default, stop it first.

- **Check it:** `bun run ios-simulator` with no flags returns at once with
  `This worktree's simulator is already running.` and the ready block, or
  starts one if none is running.
- **Stop it:** `bun run ios-simulator --stop` when you are done with iOS, or
  leave it: it keeps running across dev-runner restarts and chats until it
  is stopped or the worktree is archived. `--stop` returns once the device
  is deleted. A new device is signed in again on its first `dev:ios`.

The owner's own output, including notes it writes after the command returns,
is in `tmp/runtime/ios-simulator.log`.

### The ready block and the Xcode window

The owner shows the device in Simulator or DeviceHub. It opens the worktree's
project in Xcode only with `bun run ios-simulator --xcode`; `dev:ios` never
does. Ask for it only when you need the Xcode MCP, and stop the simulator when
you are done: an open Xcode watches the files of all worktrees, can't keep up
with their builds, and once cost this Mac 20 GB. When that happens,
`ios-simulator` and the dev runners print `macOS holds … GB of file changes`.
Tell the user; don't quit Xcode yourself.

The simulator never waits for either window. Lines that
start `Xcode project window skipped` or
`The simulator is running but its window was not shown` are notes, not
failures, so do not search the output for "error" or "failed".

The ready block's `Xcode:` line shows the project window's current state.
Read it before using the Xcode MCP; run `bun run ios-simulator` again for an
up-to-date one:

| `Xcode:` line                                    | Meaning                                                                                                                                                                                |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `project window open`                            | The owner opened the project window and will close it when it stops.                                                                                                                   |
| `project window was already open and stays open` | It reused a window that was already there and will leave it open.                                                                                                                      |
| `project window still opening; …`                | Xcode has not answered yet, which can last as long as it is busy. If you need the Xcode MCP, run `bun run ios-simulator` again later until the line changes; otherwise carry on.       |
| `not opened; …`                                  | Nobody asked for Xcode. To get it, `--stop` and start with `--xcode`.                                                                                                                  |
| `no project window; open it with xed …`          | Carry on with the dev runner, `simctl`, and `axe`. Only if you need the Xcode MCP, run `xed apps/ios/Codevisor.xcodeproj`; a window you open this way stays open when the owner stops. |

A problem with the Xcode window is never a reason to create your own device:
the simulator is running and the dev runner can use it.

macOS Accessibility access for the app or terminal running the command is
needed only for the Xcode window. Without it the simulator still starts, and
the window is skipped with a note.

### Rules

- The device UDID is in `tmp/runtime/ios-simulator.json`
  (`jq -r .udid tmp/runtime/ios-simulator.json`).
- The default device is `iPhone 17 Pro` on the newest compatible installed
  runtime. Choose another with
  `bun run ios-simulator --device="iPhone 17" --runtime=27.0` before
  `dev:ios`. Device selection belongs to this command only; `dev:ios` takes
  no device flags. Select the printed device in DeviceHub if another one is
  showing.
- Leave the simulator running across dev-runner restarts. `--stop`, or
  deleting the worktree's `tmp/`, shuts down and deletes its device and
  closes the Xcode project window it opened; a window that was already open
  is left open. It never quits Xcode. Killing the command that started it,
  or the task it ran in, does not stop it. A later launch recovers a device
  orphaned by a crashed owner. Device files live in CoreSimulator's default
  location so DeviceHub can find them.
- To switch devices, `--stop` first: starting with a `--device` or
  `--runtime` that differs from the running one fails with
  `already running as …` instead of replacing it.
- Stopping can take up to 30 seconds longer when Xcode is not answering. The
  owner then deletes the device anyway and may leave the window open, with a
  `The Xcode project window was left as it is` note.
- Never quit Simulator, DeviceHub, Xcode, or `simctl` by name or pattern, and
  never boot, delete, or reuse another worktree's device.
- Rebuild and reinstall through the dev runner, not Xcode's Run button or
  the Xcode MCP's build tools, so the worktree's configuration is kept.

## Build without launching

```sh
bun run build:macos
bun run build:ios
```

- These are compile checks. `build:macos` produces an unsigned
  `Codevisor.app`, not this worktree's dev app, so do not launch it; use
  `bun run dev` to run the app.
- Extra arguments go straight to `xcodebuild`, for example
  `bun run build:macos -jobs 4`.
- They write to the same `tmp/build/<platform>/DerivedData` as the dev
  runner. Xcode builds one thing per DerivedData folder at a time, so do not
  run one while the dev runner is building that platform.
- `build:ios` needs no simulator. The Swift tests in `bun run check` and CI
  run on the host. Build archives the iOS app on every push to main.
- `bun run build:pixelbook` builds the PixelBook app the same way, and
  `bun run xcode:list` lists the macOS project's schemes and targets.

## The build queue

Many agents build on one Mac, so all heavy commands of ours share one queue.
Blood, Xcode, Swift tests, `bun run build`, `typecheck` and `test`, and the
Rust library ask it for cores by themselves. You don't need to do anything.

- Short commands don't wait for builds: `check`, `lint` and a picked test of Blood, the
  typecheck of one package, and one Vitest file. They get fewer jobs while the
  Mac is busy. They wait only
  for each other: half as many as there are usable cores run at once. A test
  of all of `packages/blood/ui` is a build, because it takes long and about
  5 GB. Name the files you changed instead.
- Long commands start in the order they came, as soon as the Mac has room. The
  queue measures what is really busy, up to 80% of the cores that macOS lets
  us use. A hot Mac switches cores off: 14 can become 6, and Activity Monitor
  then shows a full Mac as half idle. `sysctl kern.sched_recommended_cores`
  has them as a mask. A suite that
  mostly sleeps doesn't hold up others. A build that just started counts in
  full for 10 seconds. At most 6 run at once, or half as many as
  there are usable cores. Two always may, and
  one that has run for 10 minutes no longer counts as one of these.
- The queue counts memory too. Each command says how much it may take: 1 GB
  for a short one, 3 for a picked test of Blood and for a build, 8 for all
  tests of Blood. It starts when that fits in what is free, with 30% of the
  Mac kept back and what running commands still have to take counted.
- When it doesn't fit, or macOS warns that memory is short, only one build, one
  picked test of Blood and two other short commands run. While the chip
  is above 85 °C, no long command starts. That needs the optional
  `~/.codevisor-development/bin/mac-sensors`; `mac-sensors TPDX` reads it.
- A dev runner holds cores while it builds, not while the app runs.
- A simulator that starts is heavy work: about 200 processes, and 3 to 6 cores
  for minutes, also after it says that it is ready. So only one starts at a
  time, and a start and a Swift build wait for each other. It keeps its turn
  until it is quiet, 3 minutes after it is ready at most, and the Swift build
  of your own `dev:ios` waits for that too. A Swift build that has run for
  10 minutes no longer holds up a simulator.
- A starting simulator lifts the load average of `uptime` above 300 while 40% of
  the Mac is idle, because it counts every process that waits. Look at
  `top -l 2 -n 0` to see how busy the Mac is.
- `This Mac is busy with other builds; waiting for a turn` means that your
  command is in line. Leave it, and give it a long timeout or run it in the
  background. Starting it again puts it at the end of the line.
- A killed command gives its place back at once. When its compiler still
  runs, the place comes back when that ends.
- Put a heavy command that isn't one of our scripts in the queue yourself:
  `node scripts/heavy.mjs <command>`, or `node scripts/heavy.mjs --short
<command>` when it takes a few seconds, such as one test file. Add `--gigabytes <count>` when it takes more than
  that kind usually does.

The code is `packages/devtools/src/cpu-queue.ts` and `cpu-queue-line.ts`. CI, Linux and Windows don't
queue.

## Shared artifacts and disk

Version-pinned inputs live once under `~/.codevisor-development/artifacts/`
and are shared by every worktree on the same pinned version; a lock file
serializes concurrent first-time provisioning:

- GhosttyKit (`ghostty/`) and the Chromium/CEF SDK with its wrapper library
  (`chromium/`), fetched by the macOS build and linked into the worktree.
- The bun install cache (`bun-cache/`), SwiftPM's unpacked binary artifacts
  such as Sentry (`swift-artifacts/`, swapped in right after package
  resolution by `packages/devtools/src/swift-artifacts.ts`), and the signed
  Debug Chromium framework (`chromium/signed-frameworks/`). These reach the
  worktree as APFS clones, which share disk blocks until written. Swift
  artifact and Chromium entries unused for 30 days are pruned; the bun cache,
  like bun's default global cache, is not.

- The Postgres server binaries (`postgres/<version>-<platform>`, about
  150 MB on macOS) that the dev cloud and the cloud tests run, pinned in
  `scripts/postgres.lock.json`. Versions unused for 30 days are pruned.

- The Blood compilers (`blood/toolchains/<version>-<platform>`, about
  240 MB each) and their cache (`blood/cache`) for the Blood client and
  server, pinned in `scripts/blood.lock.json`. `apps/blood/dev.mjs`,
  `apps/server-blood/dev.mjs` and `scripts/blood.mjs` set them up. Blood
  keeps the cache under 8 GB by itself while it builds and tests: it drops what
  was used longest ago and what deleted worktrees left there, but nothing that
  a compile uses. Never run `blood cache prune`: it also deletes the packages
  that other worktrees compile with at that moment, and breaks them. Compilers unused for 30 days are pruned. Never download a
  compiler or make a Blood cache yourself.

- The Rust networking library (`net/turbo-cache/` and `net/swift/`): the
  xcframework and the Node addons that the `build:swift` and
  `build:node:<target>` turbo tasks in `packages/net` produce. The dev
  runners, tests, and release scripts run those tasks against this one
  cache, so a build is keyed by turbo's hash of the task's inputs
  (`packages/net/turbo.json`: the crates, `Cargo.lock`,
  `rust-toolchain.toml`, the pins in `scripts/net-build.lock.json`, and the
  build scripts). A worktree with the same inputs gets the Node addons
  restored into its own `packages/net/native`; a worktree that changes any
  input gets a different hash and compiles its own, leaving the other
  builds untouched. A lock per hash makes worktrees that need the same
  build wait for the first one instead of compiling it twice. Builds unused
  for 30 days are pruned.

  The xcframework is published once per hash into `net/swift/<hash>/`, and
  `packages/swift/Frameworks/CodevisorNetFFI.xcframework` is a symlink to
  it, like GhosttyKit. A published framework is never rewritten, and a run
  whose hash already has one skips turbo for it, so its files keep their
  timestamps and Xcode does not recompile `CodevisorNet` and everything
  that imports it. `bun run check:noop-build` builds the Mac app twice and
  fails when the second build compiles any Swift; CI runs it when the build
  pipeline changes.

- Xcode's compilation cache (`xcode-compilation-cache/`). The dev runners,
  `build:macos`, `build:ios`, and `check:noop-build` build with
  `COMPILATION_CACHE_ENABLE_CACHING` and store the results here, so a
  fresh worktree replays what any worktree on this Mac already compiled.
  Swift and Clang map the worktree's path to `/^root`
  (`*_OTHER_PREFIX_MAPPINGS`, set in
  `packages/devtools/src/compilation-cache.ts`), which keeps cache keys the
  same at every worktree path; each build writes
  `tmp/build/compilation-prefix-map.json` so LLDB maps `/^root` back (see
  "Debugging with LLDB" in `driving-dev-apps`). Release archives and the
  screenshot builds do not use it. Targets that load a package macro (the
  app target, `CodevisorCoreMac`, TCA, swift-navigation, CasePaths,
  Perception, Dependencies) still compile in every new worktree, because
  each worktree's macro plugin embeds its own build path. Xcode keeps the
  store near 10 GB (`COMPILATION_CACHE_LIMIT_SIZE`) by dropping its oldest
  data, and a store no build used for 30 days is deleted before the next
  build. The first edit to a module whose code came from the cache
  recompiles that whole module once; later edits are incremental again.
  Deleting the folder is always safe; the next build repopulates it.

Only a worktree that compiles the networking library has a
`packages/net/target` (about 6 GB of cargo output, kept so its next Rust
edit rebuilds incrementally); delete it when that worktree is done with
Rust. A fresh macOS dev run that reuses the shared build measured about
10 GB in the worktree by `du`, half of it in `tmp/build`. Measure a
worktree's real cost with private (unshared) bytes, not `du`, which counts
every clone in full. Both folders are ignored build output; deleting `tmp/`
also deletes the dev instance's data and sign-in.

The runners install dependencies themselves, and a new worktree's
post-checkout hook does too, so `bun install` is not a setup step. Only when
intentionally rebuilding GhosttyKit itself, run `bun run ghostty:build`.

## Bundled plugins

The dev server launches first-party plugins (Gmail, Linear, Slack, Sentry,
Test Events, and the rest) from `plugins/<name>/dist/main.js`. Every runner,
`--reuse-macos-build` included, builds them on each start with
`turbo run build`, so a fresh worktree's plugins start without a manual
build. The list is every `plugins/*/server.json` whose
`_meta["dev.codevisor/plugin"].bundled` names a plugin folder, the same
field the server's catalog launches from, including dev-only and
feature-flagged plugins. Libraries such as `plugins/kit` build only as
dependencies.

- **Time:** measured 3.3s with nothing built yet, which a fresh worktree
  hides behind the server's own first build (16s), and 0.7s when nothing
  changed, as turbo restores `dist` from `tmp/build/turbo-cache`.
- **Edits:** turbo rebuilds a plugin when any file in its folder, or in a
  plugin it depends on, changes. The runner does not watch them while it
  runs: the server keeps each plugin's process once it connects, so a
  rebuilt `dist` would not be used anyway. Restart the runner to run your
  edit.
- **`dev:linux`:** the container's server launches the same `dist`, which the
  runner copies into `tmp/container/app` after building it.
- **Where:** output stays in each plugin's `dist`, inside the worktree.
  Without a `TURBO_TOKEN`, which only CI has, turbo prints
  `Remote caching disabled` and uses the worktree's cache only.
- **Deleting a plugin's `dist` by hand:** its `tsconfig.tsbuildinfo` sits
  next to `dist`, and `tsc -b` would treat the plugin as built and emit
  nothing. The runner deletes that stale build info and forces the build,
  printing `Rebuilding <plugins>: dist was deleted.`

## Website and mascot playground

- `bun run dev:web` runs the website alone. The native runners also offer
  it on the banner's `www:` address. It starts when somebody opens that address
  and ends ten minutes after the last one leaves, and so does the hosted MCP.
- `bun run dev:mascot-playground` opens a browser playground
  (`apps/mascot-playground`) that renders `@codevisor/bot-mascot` straight
  from `packages/bot-mascot/src`, so package edits hot-reload with no build
  step. It has every outfit option, every animation with play, pause, scrub,
  speed and loop, live arm-rig controls with debug overlays (drag on the
  stage to move an arm's target), the sidebar figure and circle avatar at 1×,
  2× and 3× on light and dark, PNG and SVG export of the current frame, and
  the whole state in the URL, so a link opens the same outfit, animation and
  frame.

## Common mistakes

- Reading a long first build as a hang and killing it, or switching to
  `xcodebuild` or `cargo`. The networking build reports progress every 20
  seconds; a run waiting on another worktree's build says so.
- Starting the runner with the default background timeout, then finding the
  app and servers gone half an hour later.
- Running `bun run ios-simulator` before every `dev:ios`: `dev:ios` starts
  or reuses the simulator itself. Run it first only to pick a device.
- Stopping the simulator between `dev:ios` runs, which makes the next run
  boot a new device and sign it in again.
- Quitting the Mac app to "restart" it, which stops the servers too.
- Running `bun run dev:ios` for a macOS-only change, which needs the
  simulator for nothing, or `dev:linux` for a change that does not touch the
  Linux server, sandboxes, or containers, which pays for a 4 GB VM for
  nothing.
- Launching the `build:macos` product, or building in Xcode, instead of
  using the dev runner.

To drive the running apps and capture screenshots or recordings, use the
`driving-dev-apps` skill.
