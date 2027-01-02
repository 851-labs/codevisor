# Codevisor's server in Blood

The machine's server and its runner, written in Blood. It answers everything `apps/server` and
`packages/runner` answer, on the same routes, with the same database file and the same data folder.
The Node server is still the one that ships. Nothing here runs unless you start it.

The parts that run on Cloudflare (`apps/cloud`, `apps/realtime`, `apps/relay`) stay TypeScript, and
so do the plugins' own programs in `plugins`, which the server starts as separate processes.

## Programs

| Program              | Entry                  | What it is                                               |
| -------------------- | ---------------------- | -------------------------------------------------------- |
| `codevisor-server`   | `server.app.main`      | The server, the `codevisor` command and a sandbox's host |
| `codevisor-runner`   | `server.runner.main`   | Runs agents, terminals, checkouts and files              |
| `codevisor-desk`     | `server.desk.main`     | Tests only: the database behind a pipe                   |
| `codevisor-tooldesk` | `server.tooldesk.main` | Tests only: Browser Use behind a pipe                    |

`codevisor-server` picks its job from its first word:

- `serve`, or flags alone, starts the server. This is what the Mac app and `codevisor start` run.
- `cli …` is the `codevisor` command.
- `terminal-proxy …` attaches this terminal to one on a server. It is `codevisor-terminal-proxy`.
  With `--close-on-eof true`, closing its input pipe stops the shell, or just disconnects
  when using `--attach-only true`. Use this on Windows where terminating a process skips cleanup.
- `sandbox …` serves one cloud sandbox. See [Sandboxes](#sandboxes).
- `--config <file>` starts a server from one JSON file. Tests use it.
- `fit-picture`, `fit-web-picture`, `read-paper`, `run-code`, `draw-mascot`, `native-host`,
  `copy-files` and `save-database` are the server's own helpers. It starts itself again for work that handles untrusted input or runs an
  agent's code, so a crash there can't take the server down.

## Build

`dev.mjs` builds the native libraries, then passes its arguments to the Blood compiler. It downloads
the compiler pinned in `scripts/blood.lock.json` on first use and shares it, and one cache, with the
Blood client, both in `~/.codevisor-development/artifacts/blood`. Don't download a compiler or make a
cache of your own: nothing cleans those up. The client's README describes
[what is kept and for how long](../blood/README.md#compiler-and-cache).

The terminal and networking libraries are built once for the whole computer too, in `libraries` next
to the compiler. Each is named for what it was built from, so a checkout that changes the sources
builds its own. A library nobody used for 30 days is removed.

```sh
node dev.mjs programs                     # all four, for development, in tmp/blood-server/bin/<name>-dev
node dev.mjs programs codevisor-server    # one of them
node dev.mjs programs --release           # optimized, without the -dev ending
node dev.mjs check .
node dev.mjs test server.journal
```

[What each of these costs in a fresh worktree](../../packages/blood/docs/TOOLS.md#many-worktrees-on-one-mac)
has been measured. Build only the program you need, and check after each change.

Development builds come from Blood's `--dev` mode. They start faster and trap with a file and line.

### Trial servers

Only the main release build stamps `reportingChannel` into `BUILD.json`. The stage comes from
that stamp, the matching version, build number and source revision. A source revision alone,
a release compiler flag or a version such as `9.9.9` cannot enable production reporting.
Promoting an existing artifact preserves its build channel.

Without a stamp the server uses `development` and sends no faults or counts. For a reporter
trial set both `CODEVISOR_ENABLE_DIAGNOSTICS=1` and `CODEVISOR_SENTRY_DSN` to an explicit
test destination, for example `http://test@127.0.0.1:38917/1`. The saved sharing choice still
applies. `SENTRY_ENVIRONMENT` cannot override the build. Development trials never use the
embedded destination.

`node dev.mjs check .` checks the source without building native libraries. It first
looks for states without a name (`./b style --server`): bools and optional values that only make sense
together, texts with fixed words, `-1` for nothing. Each is one enum instead, or an `Option`.
`packages/blood/docs/STRUCTURE.md` says more, and how to note an exception. On Windows x64
it needs Git, the repo's Node version and the x64 Visual C++ runtime. The Windows source
check runs separately from packaging the TypeScript server.

After rebuilding the TypeScript agent runtime, run `node catalog/generate.mjs` from this
folder on both Windows and Unix when the harness catalogue changes. Windows generates
`windows_details.blood` with PowerShell installers and local application paths.
Unix generates `details.blood` with the shared list of harness IDs.

The Windows server build writes a `.frames` file beside the executable. It contains only Blood
function names and address ranges from that build. Ship it with the executable and keep the
PDB on the build machine. After a trap the server reports the precise source line and adds
caller names when the stack matches the trap. Blood 0.0.28 has no caller line tables on Windows.
Windows trials follow the same development rules as other trial servers.

On Windows the server asks ICU for the machine's time zone. The native build bundles the
IANA time zone files from the [tzdata wheel](https://pypi.org/project/tzdata/2026.6/).
The build checks the download against the digest in `native/windows/zones.mjs`. Bump the
version, archive URL and digest together when time zone rules change. Blood reads the
same TZif format as on Linux. The server needs no Python installation.

For Windows x64 native tests and `node dev.mjs programs codevisor-desk`, use an x64
Visual Studio developer shell with the Windows SDK, LLVM (clang, llvm-lib and lld-link),
the pinned Rust toolchain and installed workspace dependencies. Ghostty uses Zig's
Windows MSVC target. The developer shell supplies the x64 redistributable through
VCToolsRedistDir. With a standalone SDK, supply vcruntime140.dll in the build's
bin folder before staging. The archive needs that DLL in both bin and libexec.
The build and installer grant application packages read and execute access to
the DLL in bin so the sandbox can load it. This grant covers only that file. The database conformance kit talks to the desk over standard
input and output on Windows. Build the runner with `node dev.mjs programs codevisor-runner`.
Build the server with `node dev.mjs programs codevisor-server`. This also compiles
`bin/codevisor-desktop.exe` with the .NET Framework x64 compiler. Computer Use
requires `CODEVISOR_WINDOWS_DESKTOP=1` in a signed-in, unlocked session. Add
`bin/ffmpeg.exe` or set `CODEVISOR_VIDEO_TOOL` for recording and shared desktop audio.
Keep packaging the TypeScript runtime on Windows while the
remaining services and update path are being ported.

On Windows, a newer version goes to `server-updates/windows-<build>` in the data
folder, where the bundled link setup runs. Then the update guard moves the
`windows-build` pointer and starts the new version through the existing Windows
launcher. Keep old builds for rollback. The release still needs that launcher and
its bundled Node runtime.

Run `node --test apps/server-blood/windows/update.test.mjs` on Windows after
building the dev server, runner and TypeScript server. Stage Blood after Windows
runtime preparation and before bundling. Staging moves the prepared FFmpeg binary
into bin for the server and runner. The test uses the release packager with
stand-ins for FFmpeg, external package manifests and unused workers
and runs the TypeScript install, link and restart code against a temporary data
folder. Both launchers are bundled into their own installations. After the handoff,
the old launcher runs status, stop, start and restart through the selected Blood
build. Bind the rehearsal to port zero and check its private port record and PID
before stopping. Windows can let a loopback listener share a port with a wildcard
listener, so a port alone does not identify the test server.

`windows/stage.mjs` adds the native programs and compatibility entry points to
a disposable staging directory. The rehearsal exercises the transition with local
artifacts. It does not exercise the full release package, update feed, rollback
guard or the sandbox bootstrap's temporary scheduled task. Keep the published
Windows package on TypeScript until those paths and the remaining services pass.

ConPTY uses synchronous pipes. Separate workers with one slot each let the console
drain during a blocked paste. Shutdown repeats cancellation because a worker can
start blocking after its event wait. The child clears redirected streams so it
opens the pseudoconsole. Terminal resume records use a stable nonzero account tag.
File permissions use the full SID. Schannel uses the Windows trust store by default.

The first build needs a few more things. Each is kept in `tmp/blood-server` and built again only when
what it's made from changes:

- **Ghostty's terminal engine**, at the commit in `packages/terminal`. It needs Zig 0.16.0. Unless
  that's installed, the build downloads it and deletes it when it's done.
- **`native/net`**, the Rust networking library from `packages/net` with a C interface. It needs the
  pinned Rust toolchain. It is a workspace of its own, so a change here never rebuilds the library
  that the apps share.
- **QuickJS 0.19.0**, downloaded once and checked against a pinned hash.
- **SQLite**, from the sources and with the options that `better-sqlite3` uses.
- The C files in `native`, and two bundles made with esbuild: the programs that run inside the
  agent-code sandbox (`native/sandbox-programs.mjs`) and the mascot (`native/mascot-art.mjs`).

Don't add a `package.json` here. A workspace gets a `node_modules` folder of links, and Blood refuses
a package folder that has links in it. That's why the tests live in `apps/server-conformance`.

### On Linux

Install clang 16 or newer and lld (`apt install clang lld`). `native/linux-compiler.mjs` builds
everything against glibc 2.28, which is also the oldest that the bundled Node runs on. The headers and
libraries come from pinned Debian packages, listed in `native/linux-sysroot.lock.json`, so it doesn't
matter how new the building machine is. The programs need nothing but glibc.

`dev.mjs` also turns off two defaults of the Blood compiler: packed relocations, which need glibc 2.36,
and instructions that older processors and emulated containers don't have. Set `BLOOD_CPU` to build for
a newer processor.

`CODEVISOR_BLOOD_ARCH=arm64` builds for arm64 on an x64 machine and the other way round, into
`tmp/blood-server-<arch>`. It needs `rustup target add aarch64-unknown-linux-gnu`.

### Generated files

These folders are written by the `generate.mjs` in them, from the TypeScript that both servers share.
When its source changes, build the TypeScript server, run `node generate.mjs` from this folder, which
runs all of them, and commit what it writes. Build checks on a Mac that nothing is outdated.

| Folder                    | From                                                             |
| ------------------------- | ---------------------------------------------------------------- |
| `shapes`, `openapi`       | `packages/api`: what a request may contain, and the API document |
| `toolbox`                 | Tool descriptions and the built-in skills                        |
| `catalog`, `plugins/apps` | Plugins' manifests, and the page an in-chat app is shown in      |
| `providers`, `computer`   | Harness definitions, and the Computer Use helpers                |
| `elements`, `chrome`      | Scripts that Browser Use runs in pages, and the Chrome extension |
| `sandbox/program`         | What agents see inside the agent-code sandbox                    |

`elements/scripts` and `sandbox/program` run in a web page and in QuickJS, not in Node. A few lint
rules that only make sense in Node are off for them.

## Where things are

| Area               | Folders                                                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Starting, stopping | `boot` `app` `command` `attach` `desktops` `companion` `migrations` `welcome` `restarts` `updates`                          |
| HTTP               | `http` `routes` `shapes` `openapi` `pages` `proxy` `gauges`                                                                 |
| Database           | `db` `dbhome` `sqlite` `workspaces` `spaces` `sessions` `bots` `accounts` `settings`                                        |
| Feed               | `feed` keeps the posts, `feeddesk` answers requests, pings agents and tells other machines                                  |
| Disks              | `storage`: which disk projects and worktrees live on, and moving them to another                                            |
| Chats              | `chats` `prompts` `turns` `delivery` `asking` `resumes` `archives` `sweeps` `attachments` `botdesk` `delegates` `mascots`   |
| Runner             | `runner` `link` `wire` `journal` `agents` `terminals` `screens` `checkouts` `mirrors` `files` `previews`                    |
| Agents             | `harness` `claude` `codex` `cursor` `grok` `opencode` `pi` `muse` `antigravity` `acp`                                       |
| Harness settings   | `providers` `harnesses` `installs` `signins` `standings` `shared` `clients` `signatures`                                    |
| Tools for agents   | `gateway` `toolbox` `sandbox` `repls` `jobs` `tasks` `consoles` `hands` `copies` `clocks` `skills` `transfers`              |
| Tool servers       | `mcp` `upstream` `oauth` `foreign` `plugins` `catalog` `cel` `bridge`                                                       |
| Browser Use        | `browser` `browsing` `tabs` `cdp` `chromium` `chrome` `elements` `webpages`                                                 |
| Mac and phone      | `computer` `simulators` `iphone` `voice` `vnc` `panes`                                                                      |
| Cloud and machines | `cloud` `relay` `tunnel` `lan` `fleet` `syncing` `vault` `vms` `sandboxes` `managed`                                        |
| Helpers            | `values` `jsonc` `text` `thrown` `crypto` `secrets` `https` `git` `githosts` `processes` `environment` `webp` `qr` `papers` |
| Reporting          | `reports` `telemetry`                                                                                                       |
| Trying things out  | `stress` fills a chat with a long made-up transcript, only when `TRANSCRIPT_STRESS=1`                                       |

## How it works

### Threads and state

Each connection, each agent and each long job has a thread. What they share sits in small typed
stores in `app.App`, each behind its own lock.

- `app.later(duty)` puts background work on the errands queue (`app/errands.blood`). `app/rounds.blood`
  does what happens on a schedule.
- `app.in_lane(name)` runs work with the same name one at a time. A lane can't be entered twice by the
  same thread.
- `App.stop` closes things in a fixed order, then waits for every thread. Anything made while the
  server closes has to check `app.is_closing()` after storing itself and close itself, or the wait
  never ends.
- Ids in paths and bodies are lowercased where a request comes in, so the rest of the code compares
  them directly. Cloud chat ids are the exception and are passed on as given.

### Nobody waits for the database

Everybody's requests stop while somebody holds the database, so nobody may hold it for more than
50 ms. The log says when it happens (`Slow database call`, `Slow database change`). `The database was
held` also shows up without a slow call, when somebody works on what the database answered. The latest
call tells where that was.

- `app.with_store` is the one connection that writes. Keep work that isn't about the database out of it.
- `app.reading` is for everything that only reads. Each reader has its own connection (`app/readers.blood`),
  so it never waits for a save. It sees everything that was saved before it began.
- SQLite keeps writes in a log and moves them into the database from time to time. By itself it does
  that inside a save and waits for the disk, which took up to 1.6 seconds. `app/log_keeping.blood` does
  it on a connection of its own. Only when the log passes 128 MB does it hold the writers, for the
  last few pages.
- Large changes go in portions, like deleting or copying a chat (`chats/erasure.blood`,
  `chats/forks.blood`).

`apps/server-conformance/load` shows what apps notice while many chats work.

### Where the database lives

On a Linux machine whose data folder is on a network disk, the server works on a database in
`/opt/codevisor/data`, on the machine's own disk. A child, `save-database`, copies it back to the data
folder (`dbhome`).

- `<database>.copies.json` lists the size and time of the copies this machine saved. If the copy in
  the data folder is one of them, the server goes on with its own database. If it isn't, for example
  on a new machine, the server starts from the copy.
- A start from the copy moves every revision ahead by a million. The copy can be older than what an app
  already saw, and the app would ignore new events that carry an old number.
- It looks for changes every 15 seconds, or less often when saving is slow. The child runs at low
  priority and exits when its parent does, because its standard input closes then.
- Without room for the database twice and 1 GB to spare, the server uses the data folder directly, or
  its own database when it already has one.

### The runner

The runner is its own process, so agents survive a restart of the server. The two talk over a pipe or
a socket with the frames that `packages/runner/src/wire-frames.ts` defines.

- **One thread writes to the pipe.** Readers never do. Two full pipes would otherwise wait for each
  other.
- **Events are saved before they're sent.** The journal in `<data>/runner-events` keeps an event until
  the server confirms it, with at most 1,024 on the way. The mark that says what was confirmed is
  saved before the event files are deleted. After a crash, an event can arrive twice but never gets
  lost.
- An answer is sent after the events that came before it, so a chat never shows an answer ahead of
  the messages that led to it.
- One thread owns every terminal and handles one event at a time. A shell that prints faster than its
  events are handled is slowed down, so a flood doesn't fill the memory.

### Starting and stopping other programs

Everything goes through `processes`.

- Signal a child with `signal_child` or `signal_group`. The toolchain's own `pid()` returns 0 once a
  child has ended, and signal 0 reaches this process's whole group.
- Use `.asked()` for a question, like a version check. It ends at once when the server stops, and its
  answer isn't saved then. Use `.output()` for work that has to finish, like writing to Git or the
  keychain.
- `processes` looks at the machine's processes 4 times a second to know everything a program started,
  because a child can outlive its parent.
- As the first process of a container without an init, the server also becomes the parent of programs
  that outlive theirs. It collects those that ended 10 seconds ago and that nothing else collected.
- On a Mac without Apple's developer tools, `/usr/bin/git` opens an installer. `git` skips it.

### Native code

`native` holds the C that Blood needs, and `native/net` the Rust.

- `child_host.c` and `pty_host.c` start programs with `fork`. Between `fork` and `exec` they make only
  async-signal-safe calls, and so does everything in `launching.c`. Each word of a launch ends in a
  NUL, so the argument list points into the caller's buffer.
- A child must not get the server's open files, or it would hold connections, locks and other
  children's pipes open. Linux before 5.9 and strict containers refuse `close_range`, so `launching.c`
  reads `/proc/self/fd` there, and starts over until nothing is left to close.
- A server that is a container's first process becomes the parent of every program that outlives its
  own. `processes/adopted.blood` collects those once they've been over for 10 seconds.
- `process_table.c` prints a start time in the words of `ps -o lstart`, which is how a recorded
  process is recognised. On Linux it reads `/proc/<pid>/stat` after the last parenthesis, because a
  program's name can hold spaces and parentheses, and it reads the boot time once, because the clock
  can be set while the server runs.
- In `sqlite_host.c` a zero handle with an OK status means the text held no statement. Empty bytes can
  arrive as NULL, which SQLite would store as NULL.
- `authorities.c` picks the certificate list that HTTPS trusts on Linux: `SSL_CERT_FILE`, then the
  system's list, then the packaged `certificates.pem`. A Mac uses its own trust settings.
- Every function in `native/net` takes handles it gave out earlier and pointers that cover the
  length passed after them. `release` ends a handle.
- On Linux the server opens its signal watcher before it starts a thread. A thread that exists earlier
  would receive the signal itself, and the process would end without closing anything.

### Agents' code

Code that an agent writes runs in QuickJS, in a separate process that can't open files, use the
network or start programs. It reaches tools by asking the server over a pipe.

`native/confinement.h` locks that process down: `sandbox_init` on a Mac, and a seccomp filter on Linux
that allows only the calls a running script needs and never lets memory become executable. If the lock
can't be put on, no code runs. QEMU's user mode has no seccomp, so agents' code can't run there.

On Windows, the launcher creates a fresh AppContainer profile without capabilities.
It passes only the three standard streams and the two Windows folder variables
and assigns a single-process job with a 512 MiB limit at creation. The worker
in `bin/codevisor-sandbox.exe` checks its container, job and process restrictions
including disabled Win32k calls and dynamic code before
reading input. If any restriction fails, the engine refuses to run.

### Sandboxes

`codevisor-server sandbox --data-dir <folder>` replaces the sandbox's Node runner. It serves the chats
the cloud sends it, keeps the runner as a child, and stores what the cloud hasn't confirmed.
`--provision`, `--saved-work`, `--activate-update` and `--verify-update` are what
`packages/sandboxes` calls while it sets a sandbox up, saves its work and updates it.

## Try it

From the repo's root, with development builds in place:

```sh
CODEVISOR_BLOOD_SERVER=$PWD/tmp/blood-server/bin/codevisor-server-dev bun run dev
```

The runner with the matching name next to it is used too. Without `CODEVISOR_BLOOD_SERVER` the app
gets the Node server. `CODEVISOR_BLOOD_RUNNER` alone gives the Node server the Blood runner. New Tart
VMs install the same programs.

Don't rebuild a program that is running: macOS stops a signed program whose file changes. Copy it
first.

## Test it

`dev.mjs test` runs the unit tests, which are the `*_tests.blood` files. `apps/server-conformance`
runs the Node server's own test suites against these programs and compares both runners on the same
input. A feature counts as ported when those tests cover it.

## Package it

```sh
node release/stage.mjs 1.2.3 dist/runtime          # a folder that runs on its own, then a smoke test
node release/stage.mjs 1.2.3 dist/runtime linux-x64  # names the target, which must be this machine's
```

The release scripts still package the Node server. With `CODEVISOR_SERVER_LANGUAGE=blood`,
`scripts/release/build-server-runtime.sh` packages this one instead, and so do the Mac app and the
archives that are built from it. `build-runner-archive.mjs` sees which one it was given.

`server.boot.find_runtime` looks for these next to the program's own folder:

```
BUILD.json  VERSION  TARGET  THIRD-PARTY-NOTICES.txt
main.js  cli.js  terminal-proxy.js
bin/        codevisor-server  codevisor  codevisor-terminal-proxy  ffmpeg  node
libexec/    codevisor-runner
            draw-page/ (Linux only) PDF.js and its canvas, which draw a PDF's first page
terminal/   shell integration and terminfo, from packages/terminal/resources
plugins/    the bundled plugins, each in one file, so there is no node_modules
config/     <provider>-oauth-client.json
certificates.pem   Linux only: used when the machine has no list of its own
```

`bin/node` runs the plugins. It also runs `main.js`, `cli.js` and `terminal-proxy.js`, which replace
themselves with the Blood program: released apps and older servers start `node main.js serve`, and
they get this server under the same process id. Bundle Node from nodejs.org (set
`CODEVISOR_RELEASE_NODE`); Homebrew's needs a library from its own folder.

`CODEVISOR_BLOOD_RUNNER`, `CODEVISOR_TERMINAL_RESOURCES`, `CODEVISOR_VIDEO_TOOL`,
`CODEVISOR_PAGE_TOOL`, `CODEVISOR_PLUGINS_FOLDER` and `CODEVISOR_NODE` point at other places.

A Linux build needs nothing from the machine but glibc: SQLite, libcurl and OpenSSL are inside.

Newer versions come from our signed feed, for a server alone and for one beside an app. `BUILD.json` has the
key of the feed as `updateKey`, and `libexec/codevisor-update` ([apps/updater-blood](../updater-blood/README.md))
looks, downloads and checks. A build without either never updates itself. An app's server only says what there is and
hands the wish to the app. A server alone waits for the download in `<root>.fetched` and leaves the rest to the guard:
it swaps the folders once this server has ended, watches the new one start, and brings the old one back from
`<root>.previous` if that fails. What a change left is in `update` in the data folder.

## Differences from the Node server

[DIFFERENCES.md](DIFFERENCES.md) lists what behaves differently on purpose, and what is missing.

## Windows launcher log

The launcher appends a local `server-launch` line to `logs/server.log` for each numbered server it starts, including rollback. A `server-exit` line records the build, elapsed milliseconds and unsigned Windows exit code. If Windows ends the launcher itself, the final line can be missing and the outcome is unknown. These lines stay on the machine.
