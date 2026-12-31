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

On Windows, the `database` kit uses a worker to drain the Blood desk?s standard output. The database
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

The kits import the server's and the packages' TypeScript by name, as `@codevisor/runner/src/…`.
`package-sources.mjs` tells Vitest where those are, and `tsconfig.sources.json` tells TypeScript.

The `browser` kit leaves out three tests that read a picture's data inside the agent's code. An agent
never sees that data, because the server hands it a file. `app/browser-pictures.test.ts` covers the
same pictures through the whole server.

## Rules

Tests must never touch the accounts, keychain or browser of the person who runs them.

- The `app` kit runs on Linux too. It leaves out the features that only a Mac has: Computer Use,
  Simulator, iPhone builds, screen sharing from a Mac and local sandboxes.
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

### Windows agent tests

Build the TypeScript process helper with `node scripts/build-windows-helpers.mjs` before running the runner kit. The TypeScript runner needs an overlapped pipe on descriptor 3, as in its normal launcher. The Blood runner uses standard input and output.

Each scenario gets a private bin directory and profile. For Codex, a copy of Node runs the fixture directly as `codex app-server`. An extra launcher process would change which process stops first when a chat closes or pauses for an update. Other harnesses use a small executable that passes the arguments and standard streams to Node.
