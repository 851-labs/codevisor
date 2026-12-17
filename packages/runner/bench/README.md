# Timing Codex in Codevisor

Run this from the Codevisor root after installing the workspace dependencies.
Use Node 24, a native `codex` on PATH, Rust 1.88+ and a local checkout of
[lil-harness-kit](https://github.com/851-labs/lil-harness-kit/tree/7e7fca282121223495e8f6c26b719972d3f6ad5b).
The SDK comes from the lockfile. The checkout supplies the Rust replay server.

```sh
mkdir -p tmp
bun run --cwd packages/runner build
CODEVISOR_HARNESS_KIT=1 node packages/runner/bench/harness-kit.mjs \
  ../lil-harness-kit 30 > tmp/results.jsonl
```

The script prints medians to stderr and one JSON record per trial to stdout.
Each trial uses Codevisor’s agent runtime, the runner’s provider factories and
the real Codex executable. Temporary homes and a local Responses endpoint
keep the model and account out of the timings. Each provider gets a fresh
workspace. The first round warms up the benchmark and is discarded. Use a
multiple of six rounds to balance all provider orders.

- Open one or four chats sequentially in one directory. Measure from session
  creation to first nonempty text so deferred startup counts.
- Send two follow-ups per chat. Then prompt every open chat at once and time
  the batch until all turns finish. Sample worker count and summed Codex
  process-tree RSS with `ps` at that point. This can count shared pages more
  than once and excludes the Node host.
- Close all chats, wait for worker exit and restore each chat in a fresh
  runtime. Measure load through first text of the fifth turn.
- Validate the history, reply, terminal status, worker count and exact number
  of requests. Handle regular Codex’s asynchronous title requests separately.

The `codex-kit-isolated` control gives each chat a distinct launch environment.
This forces a separate worker per chat through the same adapter, with the
same features and workspace. It measures what sharing contributes.

## What changed on this machine

Medians on an Apple M4 Max, macOS 27.2.1, Node 24.21.0, Codex CLI 0.178.0
and Harness Kit 0.8.0. Both providers requested the same chat model on
the replay server. The benchmark ran 30 rounds for each workload and checked
2,100 chat turns and 150 title requests.

| Agent runtime                         | Regular Codex | Harness Kit | Kit with separate workers |
| ------------------------------------- | ------------: | ----------: | ------------------------: |
| New chat to first text, one chat      |       90.5 ms |     71.6 ms |                         — |
| Warm follow-up, one chat              |       7.45 ms |     7.04 ms |                         — |
| Resume after restart, one chat        |       92.0 ms |     45.7 ms |                         — |
| New chat to first text, chats 2–4     |       90.3 ms |     11.9 ms |                   43.6 ms |
| Four simultaneous turns, all finished |       26.4 ms |     18.1 ms |                   26.1 ms |
| Codex workers, four chats             |             4 |           1 |                         4 |
| Worker RSS, four chats                |     429.9 MiB |   112.7 MiB |                 403.5 MiB |

Sharing a worker saved about 32 ms when opening another chat with Harness
Kit. It accounted for most of the memory savings. For an already open chat
the median difference between providers was less than half a millisecond
in the single-chat test.

## Server check

A separate check used a running Codevisor dev instance and its local HTTP
and WebSocket API. It ran 12 paired rounds with four chats per workspace,
alternating provider order after a warm-up. Both sides used the default local
profile with an isolated `CODEX_HOME`, the bundled Codex model catalog and
loopback replay. All 288 chat replies matched the expected transcripts.
Regular Codex made 48 additional title requests.

| Server API, four chats                | Regular Codex | Harness Kit |
| ------------------------------------- | ------------: | ----------: |
| First chat to first text              |      376.1 ms |     85.0 ms |
| Chats 2–4 to first text               |      354.2 ms |     46.6 ms |
| Warm follow-up to first text          |       35.9 ms |     34.0 ms |
| Four simultaneous turns, all finished |      106.5 ms |     89.8 ms |
| Codex worker RSS                      |     482.5 MiB |   112.1 MiB |

New chat timings add session creation and connection to the time from prompt
submission to the first nonempty WebSocket text patch. This excludes the
socket handshake, transcript checks and native UI rendering. The concurrent
batch runs from the first prompt submission until the last terminal event.
Each workspace was archived and its workers exited before the next trial.

Treat these as timings for the two configurations. The experimental path
is read-only and skips regular Codex features including automatic titles,
managed accounts and Codevisor’s tool gateway. The server also handles
account checks differently. A live model adds its own network and generation
time, so these differences cannot predict the speedup for a coding task.

## Shared worker failure

A separate two-chat check killed the shared worker while both chats were
streaming. Each chat kept its partial reply and reported one failure. After
an explicit follow-up on each chat, both threads resumed on one replacement
worker. The local endpoint received each of the six prompts exactly once,
including the two interrupted prompts. Sharing reduces startup cost and
memory use, but one worker crash can stop multiple active replies.
