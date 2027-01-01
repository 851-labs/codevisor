# Conformance tests for the Blood server

These tests check that `apps/server-blood` behaves like `apps/server` and the packages behind it. They
have a workspace of their own because Blood refuses a package folder with a `node_modules` in it.

Build the programs first, then run a kit. Use the Node version in `.node-version`.

```sh
node ../server-blood/dev.mjs programs
bunx turbo run build --filter=@codevisor/server
node run.mjs app gateway tunnel
node run.mjs server routes/sessions.test.ts -t "archives"
node run.mjs runner claude-chats stopping
```

`run.mjs` takes the kit's name, then the tests to run, then options for Vitest. Without tests it runs
the whole kit. It uses the `-dev` programs in `tmp/blood-server/bin`. Set `CODEVISOR_BLOOD_SERVER`,
`CODEVISOR_BLOOD_RUNNER`, `CODEVISOR_BLOOD_TOOL_DESK` or `CODEVISOR_BLOOD_DESK` to use another.

## Kits

| Kit        | Folder    | What it does                                                                        |
| ---------- | --------- | ----------------------------------------------------------------------------------- |
| `server`   | `app`     | Runs the route tests of `apps/server` with the Blood server behind them             |
| `app`      | `app`     | Whole-server tests for what those can't reach: the cloud, sandboxes, the command    |
| `runner`   | `runner`  | Gives the same scripted agent or folder to both runners and compares every answer   |
| `database` | `db`      | Runs the tests of `packages/db` against the Blood database through `codevisor-desk` |
| `browser`  | `browser` | Runs the Chrome tests of `packages/automation` through `codevisor-tooldesk`         |
| `sandbox`  | `sandbox` | Runs the agent-code tests of `packages/automation` against Blood's sandbox          |

The Windows `runner` terminal tests use Git for Windows for `sh` and Node for raw input and size changes. ConPTY can repaint a line or move its title sequence between writes. The paste and typing tests compare the program text and exit status. The redraw test compares the terminal controls too. Windows tests the program status reply through an external terminal because neither runner delivered the full escape sequence to a program reading from ConPTY here.

Before running the full `sandbox` kit on Windows, run `node scripts/build-windows-helpers.mjs` from
the repository root and put Python 3 on PATH as `python3`. The browser host test launches the
Windows executable with a temporary manifest. The Linux helper test uses a simulated desktop.

On Windows, the `database` kit uses a worker to drain the Blood desk's standard output. The database
API is synchronous, so the worker keeps reading while the caller waits, including during migration
progress callbacks.

The `server` kit leaves out `plugins/accounts/plugin-account-routes`, which would reach real sign-in
services, and `routes/harness-updates`, which would run real installers. The other tests get a shell
that refuses installers.

In the `server` kit some of Node's tests can't pass. They reach into the Node process to stop a clock
or replace a function, which has no equal in another process. The `app` kit covers the same behavior
from outside:

| Tests that can't pass in `server`                                               | Covered in `app` by     |
| ------------------------------------------------------------------------------- | ----------------------- |
| `routes/bot-fork-machines`                                                      | `bot-fork-machines`     |
| `routes/bot-threads-fleet`, `routes/remote-creators`                            | `machine-bots`, `fleet` |
| `routes/bot-roster`, on two machines                                            | `machine-bots`          |
| `routes/auto-resume`, `routes/bot-usage-hold`                                   | `usage-limits`          |
| `routes/runtime-account-follow`                                                 | `chat-accounts`         |
| `routes/session-fork`                                                           | `chat-forks`            |
| `routes/session-tasks`, `routes/session-config`, `routes/session-orchestration` | `chat-agents`           |
| `routes/workspace-git`, reused branches                                         | `branch-pull-requests`  |
| `routes/feed`, on two machines                                                  | `feed`                  |
| `routes/update-run-routes`                                                      | `updates`               |
| `restart-drain`, the progress test                                              | `app-update-progress`   |
| `sandbox-cloud`                                                                 | `cloud-sandboxes`       |

### What still fails in the `server` kit

The goal is zero. `node run.mjs server --on-node` runs the same tests against the TypeScript server
in a process of its own (`app/node-server.mjs`). A test that fails there in the same way reaches into
Node's process and needs rewriting. A test that passes there and fails on Blood shows a gap in Blood.
The stand-in has no plugin catalog, desktop, simulators, voice or sandboxes, so a test of those that
fails on both with different errors still has to be read.

On January 1, 2027, 252 of 2,836 tests failed on Blood:

| Area                                  | Failing | Same failure on Node | To be read or checked |
| ------------------------------------- | ------: | -------------------: | --------------------: |
| Chats, turns and queues               |      50 |                   45 |                     5 |
| Bots, feed and other machines         |      55 |                   45 |                    10 |
| Sync and settings                     |      25 |                   19 |                     6 |
| Harness sign-ins and accounts         |      13 |                   13 |                     0 |
| Files and Git                         |      11 |                   11 |                     0 |
| Plugins and tool servers              |      22 |                   10 |                    12 |
| Sandboxes                             |      38 |                   38 |                     0 |
| Screen, desktop, simulators and voice |      37 |                   20 |                    17 |
| Now and then                          |       1 |                      |                     1 |

The tests in the last column have all been read. Each passes in a fake service or watches a function
inside Node's process, and none shows a gap in Blood.

The one that fails now and then is the restart test in `routes/fresh-agent-sessions`. Its fake
runtime restarts without closing the runner's connection, and the fake runner reports that its agents
are gone up to 3 ms later. A message sent in between goes to the old agent. When a real runner goes
away its connection closes, and Blood then forgets its agents at once.

A rewritten test has to pass in Node's own suite, with `--on-node` and on Blood.

Where the TypeScript server is wrong and Blood is right:

- A terminal whose id starts with a colon, such as `:bg:job`, belongs to any chat that has no agent
  yet, so archiving that chat's workspace refuses the terminal. In Blood it belongs to no chat.
- When Chrome connects twice and the older connection answers last, the TypeScript server keeps the
  older one and closes the newer. Blood keeps the newest (`app/browser-use.test.ts`).
- After a self-update without systemd, the TypeScript server writes its log to `/dev/null`. Blood keeps
  writing to `server.log`.
- A TypeScript server started by any systemd service, such as cron, asks `systemctl` to restart
  `codevisor-server.service` after an update, and the update fails when there is no such unit. Blood
  asks only when it runs in that unit.
- A chat's agent isn't installed, but the account's settings say it belongs on the machine, as right
  after a sandbox is restored. Blood starts the install itself, and the message waits for it. When the
  install fails, Blood gives the reason, and the next message tries again
  (`app/harness-installs.test.ts`). The TypeScript server waits only for an install that has already
  started. Both say plainly when the agent isn't installed (`routes/missing-harness`), and neither
  reports it as an error.

When a provider refuses a prompt, both servers end the turn normally, show the provider's own words and
report nothing (`runner/codex-work.test.mjs`, "explains failed turns").

The kits import the server's and the packages' TypeScript by name, as `@codevisor/runner/src/…`.
`package-sources.mjs` tells Vitest where those are, and `tsconfig.sources.json` tells TypeScript.

The `browser` kit leaves out three tests that read a picture's data inside the agent's code. An agent
never sees that data, because the server hands it a file. `app/browser-pictures.test.ts` covers the
same pictures through the whole server.

## Rules

Tests must never touch the accounts, keychain or browser of the person who runs them.

- The `app` kit runs on Linux too. It leaves out the features that only a Mac has: Computer Use,
  Simulator, iPhone builds, screen sharing from a Mac and local sandboxes.
- Windows leaves out the three desktop suites that need X11 and D-Bus and the standalone
  sandbox runner update that uses flock. Its app kit checks rejection of unofficial feeds.
  Run the numbered Windows installer test in `apps/server-blood/windows/update.test.mjs` and
  the real server handoff in `apps/update-rehearsal` for installation and rollback. The two
  Unix archive tests swap a shell script into a folder and use a local HTTP feed.
- A clean container gives the most reliable results on Linux. Elsewhere, unset `CLAUDE_CONFIG_DIR` and
  every `CODEVISOR_…` variable, keep `TMPDIR` on the disk that holds `/tmp`, and expect the desktop
  tests to fail on a machine that has a desktop of its own. `first-run` needs a `TMPDIR` outside
  `/tmp`, because the server never offers projects from there.
- `better-sqlite3` has to be built for the Node version you run and for the container's glibc.
- Set `BLOOD_TEST_TIMEOUT=60000` for the desktop tests. Setting a desktop up takes about 10 seconds.
- In a Linux container, run the `runner` kit under a process that collects finished processes (an
  init, or `unshare --pid --fork --mount-proc`). Without one the TypeScript runner waits forever for
  programs that already ended, and its side of a test runs into the time limit.
- On Linux, set `CODEVISOR_PAGE_TOOL` to a packaged server's `libexec/draw-page/draw-page` for the tests
  that draw PDFs. A Mac draws them itself.
- Start servers with `startWithStandIns` or `startMachine`. They use a temporary home folder and an
  empty `PATH` with stand-in programs from `app/stand-ins`.
- Anything that moves sign-ins between accounts signs the real Claude Code out when it runs against
  the real home folder. Those tests set `BLOOD_SERVER_SHARES_ACCOUNTS` and need a temporary one.
- A machine that joins an account installs the account's agents with their real installers, and
  Homebrew writes outside the temporary home folder. A second server for a try-out needs a `PATH`
  without `brew` and stand-in installers.
- Use `openCloud`, `openReports`, `openProvider` and `openVoice` for the services Codevisor talks to.
- Whole-server tests use `openThrowawayChrome`. Chrome started with a temporary home folder asks for
  the keychain and hangs until somebody answers.
- The `browser` kit is the exception. It needs the real home folder for the same reason, and starts
  Chrome with its own empty profile.
- Desktop and service tests set `CODEVISOR_DESKTOP_ROOT` and use stand-ins for `sudo` and
  `systemctl`.

## Writing tests

- Wait with `vi.waitFor`, and give it a generous timeout. A loaded machine can be ten times slower.
- Don't block the test's process with `execFileSync` while a stand-in service runs in it.
- An agent goes idle after its turn ends. In the `runner` kit, `open` and `say` wait until both runners
  are quiet. Wait with `side.untilQuiet()` after anything else, or two events can arrive in either order.
- A sandbox's stand-in lives under `/tmp`, because a socket's path can't be longer than 104 bytes.

## Settings for the `app` kit

| Variable                   | Meaning                                                      |
| -------------------------- | ------------------------------------------------------------ |
| `BLOOD_SERVER_LOG=1`       | Prints what the server says                                  |
| `BLOOD_TEST_TIMEOUT`       | Milliseconds for one test, 8,000 unless set                  |
| `BLOOD_WORKERS`            | Test files at the same time, 6 unless set                    |
| `BLOOD_SERVER_MOUNT_TABLE` | A file that stands in for the machine's list of disks        |
| `BLOOD_SERVER_…`           | Switched on by tests that need a part that is off by default |

### Windows conformance

| Windows behavior                                                                                                                                                                                 | Covered in `app` by                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `POST /v1/exec` runs a command longer than 40,000 characters via a private PowerShell script, preserves Unicode output and exit status, cleans up on exit and timeout, and sends no Sentry event | `serve.test.ts` and `windows-exec.ts`                                  |
| Cloud and provider sign-ins and edited Claude settings keep owner-only Windows access lists                                                                                                      | `cloud.test.ts`, `provider-sign-ins.test.ts` and `native-mcps.test.ts` |

### Windows agent tests

Build the TypeScript process helper with `node scripts/build-windows-helpers.mjs` before running the runner kit. The TypeScript runner needs an overlapped pipe on descriptor 3, as in its normal launcher. The Blood runner uses standard input and output.

Each scenario gets a private bin directory and profile. For Codex, a copy of Node runs the fixture directly as `codex app-server`. An extra launcher process would change which process stops first when a chat closes or pauses for an update. Other harnesses use a small executable that passes the arguments and standard streams to Node.
