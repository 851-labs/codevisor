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

`app/storage` runs on both servers, with `--on-node` for the Node one. Its test of a full disk mounts a
disk of 4 MB, on Linux with `sudo`, and is skipped where that asks for a password.

The `server` kit leaves out `plugins/accounts/plugin-account-routes`, which would reach real sign-in
services, and `routes/harness-updates`, which would run real installers. The other tests get a shell
that refuses installers.

### Tests that work only inside Node

The `server` kit passes on Blood, so a failure there is new. It skips 249 of Node's 2,849 tests, listed
by name in `app/inside-node.json`. They replace a service, a function or the clock inside the Node
process, or look at its memory, and none of that reaches another process. The `app` kit covers the same
areas from outside:

| Area                                   | Skipped | What the tests do                                                                        | Covered in `app` by                                                                                                       |
| -------------------------------------- | ------: | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Chats and turns                        |      23 | Hold a turn, a job or a retry inside the process, or watch calls to a fake agent runtime | `chat-agents`, `chat-accounts`, `gateway`, `usage-limits`, `remote-work`, `events-while-reading`, `two-at-once`           |
| Bots                                   |      20 | Run several machines in one process, or move the process's own clock                     | `machine-bots`, `bot-fork-machines`, `bot-pictures`, `usage-limits`, `cloud-sandboxes`                                    |
| Agents and files on other machines     |      38 | Run several machines in one process, or hand the server a fake gateway                   | `fleet`, `machine-bots`, `feed`, `remote-work`, `cloud`, `cloud-sandboxes`                                                |
| Projects and workspaces                |       6 | Wait for a job inside the process, move its clock, or break a step in the middle         | `branch-pull-requests`, `remote-work`, `a-minute-later`                                                                   |
| Sign-ins and accounts                  |      24 | Hand the server a fake account service                                                   | `account-sign-ins`, `provider-sign-ins`, `shared-accounts`, `git-hosts`, `first-run`                                      |
| Plugins, tool servers and skills       |      24 | Hand the server a fake plugin, tool server or skill manager                              | `plugin-accounts`, `plugin-discovery`, `plugin-events`, `managed-plugins`, `mcps`, `native-mcps`, `skills`, `two-at-once` |
| Messages of an app                     |       1 | Expect what the Blood server does differently on purpose: it says who wrote them         | `app-messages`                                                                                                            |
| Settings that sync                     |       8 | Seed or watch the tool server manager and the harness installer inside the process       | `old-identity`, `mcps`, `harness-installs`                                                                                |
| Sandboxes                              |      39 | Hand the server a fake sandbox service                                                   | `sandboxes`, `cloud-sandboxes`, `managed-plugins`                                                                         |
| Codevisor Cloud and direct connections |       9 | Hand the server a fake cloud connection                                                  | `cloud`                                                                                                                   |
| Screens, simulators and voice          |      37 | Hand the server a fake desktop, screen, simulator or voice service                       | `desktop-setup`, `desktop-command`, `linux-desktops`, `screen-sharing`, `simulators`, `voice`                             |
| Starting, updating and pages           |      17 | Start parts of the server by hand, or hand it a fake updater or page reader              | `serve`, `updates`, `app-update-progress`, `web-pages`, `machine-doors`, `awake`                                          |
| Test tools                             |       3 | Test the test fixtures or a tool for developers                                          | Not needed                                                                                                                |

Nothing outside Node covers these, because they need a fault or a moment that only the process itself
can cause:

- A new agent's first message can't be saved, and somebody has switched the branch of its new worktree
  meanwhile (`routes/agent-start`). It takes a disk that refuses one write in the same second.
- One server keeps trying to save while another sends the same chat's messages
  (`routes/prompt-queue-retry`). The test runs two servers in one process. Outside Node each has its
  own, and a second one on the same data is refused (`app/serve`).

`node run.mjs server --every-test` runs the skipped tests too. `node run.mjs server --on-node` runs all
of them against the TypeScript server in a process of its own (`app/node-server.mjs`). A new test that
fails there in the same way reaches into Node. Write it so that it works from outside. To make saving
fail, for example, use a database trigger (`failing-saves-test-support.ts`). Add a test to the list only
when that can't be done, and say above if nothing else covers it. A test that passes there and fails on
Blood shows a gap in Blood.

Where the TypeScript server is wrong and Blood is right:

- The tools, the sign-in or the connection of a tool server that doesn't exist. The TypeScript server
  answers with 500, Blood with 404.
- A terminal whose id starts with a colon, such as `:bg:job`, belongs to any chat that has no agent
  yet, so archiving that chat's workspace refuses the terminal. In Blood it belongs to no chat.
- When Chrome connects twice and the older connection answers last, the TypeScript server keeps the
  older one and closes the newer. Blood keeps the newest (`app/browser-use.test.ts`).
- After a self-update without systemd, the TypeScript server writes its log to `/dev/null`. Blood keeps
  writing to `server.log`.
- After an update, a person answers a question from before it. The TypeScript server saves the answer and
  the message that carries it in two steps, so the agent can get the restart notice without the answer.
  Blood saves both at once.
- A TypeScript server started by any systemd service, such as cron, asks `systemctl` to restart
  `codevisor-server.service` after an update, and the update fails when there is no such unit. Blood
  asks only when it runs in that unit.
- A chat's agent isn't installed, but the account's settings say it belongs on the machine, as right
  after a sandbox is restored. Blood starts the install itself, and the message waits for it. When the
  install fails, Blood gives the reason, and the next message tries again
  (`app/harness-installs.test.ts`). The TypeScript server waits only for an install that has already
  started. Both say plainly when the agent isn't installed (`routes/missing-harness`), and neither
  reports it as an error.

When a provider refuses a prompt, both servers end the turn with `stopKind: "refused"`, show its words and
report nothing (`runner/codex-work.test.mjs`, "explains failed turns").

The kits import the server's and the packages' TypeScript by name, as `@codevisor/runner/src/…`.
`package-sources.mjs` tells Vitest where those are, and `tsconfig.sources.json` tells TypeScript.

The `browser` kit leaves out three tests that read a picture's data inside the agent's code. An agent
never sees that data, because the server hands it a file. `app/browser-pictures.test.ts` covers the
same pictures through the whole server.

## Comparing both servers on one folder

The kits above show that both servers keep their promises. `compare` shows what nobody thought of:
each server gets its own fresh copy of the same home folder, one after the other, and every answer is
compared field by field.

```sh
node ../update-rehearsal/scripts/heavy-folder.mjs <unpacked released server> ~/compared 0.5 300
node run.mjs compare ~/compared                  # --part reading|changes, --only word, --many 60, --report file
```

- **Reading:** every route that the TypeScript server's source names, with real ids from the folder,
  the next pages included.
- **Changes:** the same run of changes (`compare/changes.mjs`): create, rename, move, archive, queue,
  settings, with a scripted Codex, then a wrong body for every route that writes. It compares the
  answers, the events that apps hear, what the routes say afterwards and every row in the database.

Both servers make up ids, each its own. An id of the one must stand for the same thing everywhere in the
other (`compare/twins.mjs`).

`compare/left-out.mjs` names every field that isn't compared, and why: moments, ids that a server makes
up, words drawn at random. Add a field only when you know why it differs. Otherwise it's a gap: repair
it, and write a test that runs against both servers.

Run it on a quiet computer. On a busy one, questions take longer than their 60 seconds, and what a change
sets off is heard only during the next one. Both then show up as differences.

The folder is put back at the end. Give it where it was made, because the projects in it know their
place, and keep four times its size free on the disk. Build both servers first. The command refuses your
own home folder, but a server finds the agents that are installed on the computer, so use one without
any, or hide them.

## Load

`load/load.mjs` starts a server with a home folder of its own and lets 30 chats work at once. Each has
a scripted Codex (`load/codex.mjs`) that writes, runs commands and prints, and a busy terminal. Three
apps follow every chat. Meanwhile it asks for things and shows how long the answers took.

```sh
node load/load.mjs --chats 30 --apps 3 --seconds 60 <server program>
```

It works with both servers. Nothing should take longer than 50 ms. The disk matters as much as the
processor, so leave the machine alone meanwhile.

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
| `BLOOD_TEST_TIMEOUT`       | Milliseconds for one test, 30,000 unless set                 |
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
