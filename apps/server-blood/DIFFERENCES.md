# Where the Blood server differs from the Node server

Everything not listed here should behave the same. If it doesn't, that's a bug.

## Missing

- Windows x64. Local archives support the TypeScript launcher, numbered updates and the sandbox.
  The published package still runs TypeScript. The switch needs a full release and rollback trial.
- URL patterns with lookaheads in Browser Use.
- Validation messages name the field and what was expected, in fewer words than Node's.

## General

- JSON answers carry `Content-Length`. A quiet connection closes after 60 seconds.
- A change to a workspace or a bot and the event about it are saved in one transaction.
- Archiving finishes in the background.
- An attachment less than an hour old is never swept.
- Pictures, PDFs and previews are decoded in a child process.
- HTTPS follows the proxy variables of the environment.
- A page of the browser at `localhost` is looked for at `::1` and at `127.0.0.1`, and comes from `::1`
  if both answer, as in Chromium. Node only tries `127.0.0.1`, so a dev server that listens on `::1`
  alone is refused there.
- The proxy of the browser tries the next address of a site after 250 ms if the one before is silent.
- A version check or another look-up ends at once when the server stops.
- As a container's first process, it collects programs that other programs left behind. In Node they
  stay as zombies.
- After a trap the process ends. It's reported when the server starts again.

## Disks

- Moving projects to another disk is refused when a file's name isn't valid UTF-8. Node leaves such
  files behind without saying so.
- A server that stops while it removes the old files finishes that at the next start. Node waits for
  the whole removal.

## Runner

- Closing a terminal hangs up on its shell first, as closing a window does. An idle shell ignores the
  request to end that Node sends, so Node waits 10 seconds and then kills it.
- Two requests for a session's terminal while it starts get the same terminal. Node starts two.
- A viewer sees how a terminal ended before the terminal is gone. In Node either can come first.
- The event journal saves what was confirmed before it deletes the events. Node does it the other way
  around and can lose the mark in a crash.
- Output from a command stops at 128 MiB per stream. Node stops some commands at 1 MiB.
- On Windows Git may use paths longer than 260 characters in a worktree. In Node a repository with
  such a path gets no worktree.
- Writing an env file through a link that points nowhere fails. Node creates the file it points to,
  which can be outside the project.
- A repository address with a broken percent escape is read as written. Node throws.
- A file name with a tab in it shows its changed lines. Node shows none.
- `æ` and a few rare pairs sort differently next to Chinese, Japanese and Korean characters.

## Agents

- Claude's gateway token isn't on its command line.
- A message that an app wrote in a chat reaches the agent in a block that says so, calls no skill or
  command, and never answers a question that the agent asked the user. In Node it looks as if the
  user had written it.
- An agent's process that has died is replaced. Node keeps handing it out for Codex, Pi, Muse and
  pooled OpenCode servers.
- An agent whose program never says anything is there once, is ended after 60 seconds and then left
  alone for a while (`harness/README.md`). Node starts one more each time somebody asks, and leaves it.
- An agent that hangs ends by force when somebody stops or closes its chat and it isn't done after 10
  seconds, or 2 in an update (`harness/README.md`). Node waits for its answer without a limit.
- After an update three chats go on at once, and the next one as soon as one of them speaks. Node wakes
  one every three seconds.
- A turn that begins while the server pauses for an update is stopped too. Node waits 15 seconds for it.
- Closing a Pi chat in the middle of a turn ends the turn.
- Bursts of messages from Grok, Cursor and OpenCode stay in order.
- `opencode serve` that never prints its address gives up after a while.
- Provider lists remember the 64 newest sign-in flows.

## Tools for agents

- Agents' code runs in its own process. Node runs it in a thread of the server.
- Output of a command on another machine goes straight to a log file and ends when the shell exits.
  Commands get 2 seconds to clean up. The last 1,000 are kept.
- A tool call from another machine that fails always answers 422. Node answers 500 for some failures.
- Skill archives are limited to 512 MB, or 256 MB from another machine.
- Tool servers: only the original `initialize` handshake, no standing GET stream, no DPoP, no redirect
  to another address, and 404 for a server that isn't there.
- Plugin events: 2,000 webhook ids are remembered. A schedule that limits the day, the weekday and the
  month runs on every day that matches one of the first two, as cron does.
- Connecting a plugin without being signed in to Codevisor answers 409 with a reason.

## Browser Use, Computer Use and voice

- The server downloads Chromium itself, at a pinned version with a checksum.
- A debugging connection that drops stops the browser. Node keeps one it can't talk to.
- Computer Use's helper programs are part of the server's file.
- One question about screen permission is shared by everyone who waits for it.

## Screen sharing

- Reading from the desktop pauses while 4 MB wait for a viewer, and a viewer that takes nothing for
  10 seconds is let go.
- Whether a desktop is still shared is checked every 5 seconds.

## Bots

- Files that arrive for a copied bot wait in `<data>/arriving-bot-homes`. What's left there after 10
  minutes is removed at the next start.
- Names are compared without upper and lower case. A machine that can't be reached answers 503.
- Mascot pictures are drawn by the same art as before, in the server's script engine, and saved as
  lossless WebP. The 96 newest stay in `<data>/mascot-loops`.

## Accounts

- Callers that wait for a shared account share one later check.
- A broken keychain item falls back to the file.
- Muse's and Antigravity's shared sign-ins aren't refreshed, because their endpoints aren't known.
  Node sends them to Claude's.

## Cloud sandboxes

- The sandbox runs the normal server program with the runner as its child.
- Events are confirmed once the cloud has stored them, with at most 1,024 on the way.
- When only the runner ends, its turns are reported as interrupted.
- Files live in `<data>/runner-files`.
- A sub-agent's title is the first line of its prompt.
- Wrong tool arguments answer 400. Setting a sandbox up twice is refused before the invite is used.
- When a background command on another machine ends, the sandbox's chat hears about it. Node refuses
  that report.

## Sandboxes on this machine

- Only Tart, Apple's `container` and Tart Orchard. The others are run by the cloud.
- 256,000 bytes of a command's output are kept. One image is built at a time.
- An id is checked before it's used as a file name.
- Removing a sandbox waits up to 5 seconds for its setup to stop.

## Data from another computer

- Copied to another Mac or Windows PC, the data gets a server ID of its own at the first start there, and that computer
  joins the account as a new machine. Node runs on as the same machine, and the two throw each other out of the relay.

## The `codevisor` command

- A flag without its value and an extra word are refused. Node starts with a default instead.
- The command only speaks to the server that runs with this person's data, and never guesses a port. `--port` with
  another one says that Codevisor isn't running, and `status --json` names no port then.
- `codevisor stop` only ends the process that holds the lock on this person's data, or that has just answered as their
  server. The number in `server.pid` isn't believed.
- `codevisor restart --when-paused` pauses the chats first, and leaves the server alone when that would end
  somebody's work. `POST /v1/restart/drain` with the reason `systemUpdate` refuses then with 409 and `workRuns`.
- `--log-level` is gone. Yes or no questions take a typed answer.
