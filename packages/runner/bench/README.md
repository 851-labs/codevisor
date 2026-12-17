# Measuring Harness Kit in Codevisor

[Results](./results.md) · [Try the adapters](../../adapter-harness-kit/README.md)

The control is the existing Codevisor provider. `kit` swaps in Harness Kit’s native transport and leaves one process per chat. `shared` also lets compatible Codex chats use one app-server. All three go through the same Codevisor chat, approval, title and configuration code. This measures how much the integration costs and how much work can be saved by reusing a process.

## Before running

Use Node 24, Bun, Rust 1.88 or newer, the native CLIs on PATH and a local [Harness Kit checkout](https://github.com/851-labs/lil-harness-kit/tree/65690039d2a941c01ed46506f15b00051163cac2). The checkout supplies the Rust replay server, including OpenCode Code Mode and Gemini and Antigravity tool histories. The JavaScript SDK comes from the Codevisor lockfile and Bun patch.

Run from the Codevisor root on an otherwise idle machine. Set `KIT` to the checkout path. The commands below assume a new output directory.

```sh
export KIT=../lil-harness-kit
bun install --frozen-lockfile
bun run --cwd packages/runner build
node --test packages/runner/bench/*.test.mjs
mkdir -p tmp/kit-results
```

## Runner

The runner uses the production provider factories, Codevisor’s agent runtime and a real CLI per agent. Agents talk to a local streaming server in disposable homes and workspaces. Each timed trial checks exact reply text, prompt history, request counts, turn IDs, terminal events and worker shutdown. An unexpected replay request fails the run.

```sh
set -e
export CODEVISOR_HARNESS_KIT=acp-agents
bench() {
  node --disable-warning=CLAUDE_SDK_CAN_USE_TOOL_SHADOWED packages/runner/bench/harness-kit.mjs \
    "$KIT" "$2" "$1" "$3" "$4" > "tmp/kit-results/$1-$4.jsonl"
}
for agent in codex claude-code gemini opencode-acp antigravity-acp; do
  bench "$agent" 30 1,4 text
  bench "$agent" 12 2 cancel
  bench "$agent" 18 4 mcp
done
node packages/runner/bench/report.mjs tmp/kit-results/*.jsonl > tmp/kit-results/report.json
```

The CLI takes the Kit path, round count, agent ID, chat counts and workload. Use even counts and multiples of six for Codex. One warm-up round is discarded. Within each round, two variants alternate order or three rotate through all six permutations. Standard output is JSONL, with progress and medians on standard error.

| Workload | What a trial does                                                                                                                                                                                                                                                          |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text     | Open one or four chats sequentially in a single directory. Send two more turns per chat, then send prompt four to all chats together. Close everything, create a fresh runtime and load each saved chat for prompt five.                                                   |
| MCP      | Repeat the text workload with one validated echo tool call per turn. Each chat receives its own HTTP gateway URL through Codevisor. The server rejects any call routed to another chat, repeated arguments or a missing turn. OpenCode invokes the tool through Code Mode. |
| Cancel   | Start two chats. Hold a partial second reply on the first chat, complete a second prompt on its peer, then cancel the held turn. Verify a single cancelled result and record whether the runtime can be reused.                                                            |

Codex emits one title request per new chat. The proxy checks these separately and handles the tool discovery step for MCP. Claude’s proxy strips known CLI metadata from user messages while preserving unrelated text for rejection by the replay server. The Claude SDK warns when Codevisor’s default permission mode takes precedence over its callback. The command suppresses that specific warning during timed runs. No model generates tool choices or text.

## Server

This second test uses the real macOS development server, runner, database and HTTP and WebSocket endpoints. Build the dev app with `bun run dev` once and stop it before using `--reuse-macos-build`. Use a disposable worktree and keep other chats closed. Run one block at a time and stop the dev process between variants.

### Codex

Initialize a disposable profile once. The parent shell runs the benchmark. A second terminal at the same checkout runs Codevisor.

```sh
node packages/runner/bench/server.mjs --init > tmp/kit-codex-home
export CODEX_HOME="$(cat tmp/kit-codex-home)"
```

In the dev terminal, repeat the export and start the desired variant. For `regular`, `kit` or `shared` use `0`, `1` or `1,codex-shared`, respectively.

```sh
export CODEX_HOME="$(cat tmp/kit-codex-home)"
env -u OPENAI_API_KEY -u CODEX_API_KEY CODEVISOR_HARNESS_KIT=1,codex-shared,acp-agents \
  bun run dev --reuse-macos-build
```

In the benchmark terminal, set `URL` to the local address printed by the dev runner. Match the variant to the dev launch. The last two numbers are the block size and completed round count for this variant.

```sh
node packages/runner/bench/server.mjs "$KIT" "$URL" shared 30 0 \
  > tmp/kit-results/server-codex-shared-0.jsonl
```

Before sending a prompt, this test checks the worktree, default profile, absence of saved Codex credentials, isolated worker files and expected process count. It serves Codex’s own bundled model catalog.

### Claude Code and ACP agents

Create a separate disposable dev profile. It looks up the CLIs on PATH once. The profile contains short shell launchers, a disposable database and per-agent settings. Keep this environment local to the benchmark terminals.

```sh
node packages/runner/bench/server.mjs --init-agents > tmp/kit-agent-home
export REPLAY_HOME="$(cat tmp/kit-agent-home)"
```

In the dev terminal, start a block. Use `0,acp-agents` for the control and `1,acp-agents` for Kit.

```sh
(
  . "$(cat tmp/kit-agent-home)/dev-env"
  CODEVISOR_HARNESS_KIT=1,acp-agents bun run dev --reuse-macos-build
)
```

In the benchmark terminal, set `URL` to this instance’s address and run one block per installed agent. Use a distinct filename and offset for each block. Choose a fresh offset for a new block of the same agent and variant.

```sh
for agent in claude-code gemini opencode-acp antigravity-acp; do
  node packages/runner/bench/server.mjs "$KIT" "$URL" kit 5 0 "$agent" \
    > "tmp/kit-results/server-$agent-kit-0.jsonl"
done
```

Claude Code requires a managed account. The benchmark creates or reuses a profile named `Isolated replay` in the disposable instance and refreshes its status through the local CLI. No real login is needed.

Each launcher replaces its environment with the trial’s isolated home, loopback endpoint and dummy credentials. It runs the original executable with its original arguments. The benchmark checks the server PID, the dev launcher’s transport setting and the launched workers before prompting. Shell launch and the SDK’s normal startup are included in both variants. If your shell puts another executable first, fix PATH and restart the dev instance before trying again.

## Reading the output

- First text starts at chat creation or resume, so deferred startup counts. Additional chats are the second through fourth in a four-chat trial. Warm latency starts at prompt submission. Batch time runs from the first concurrent submission until all chats finish.
- Server trials use four chats, one warm follow-up each and a concurrent third turn. New chat latency adds HTTP creation and connection to prompt submission through the first nonempty WebSocket text patch. Transcript verification, WebSocket setup, process inspection and UI rendering are outside the timer. Each trial archives the workspace, closes its workers and deletes its test chats and project.
- RSS is a single `ps` sample after the concurrent batch or while cancellation is pending. Runner measurements include worker descendants. Server measurements cover direct worker processes. These figures exclude the parent application and can count shared pages more than once.
- The report pools observations for medians and p95. For each runner round it compares the variant’s median to the control median, then takes the median percentage change across rounds. The 95% interval resamples whole rounds 5,000 times with a fixed seed. Negative change indicates a reduction. Server variants run in separate blocks, so the report omits paired intervals for them.
- Use one JSONL file per block and unique, contiguous round numbers starting at 1 for each variant. Re-run the report command with all completed files. It rejects missing variants, gaps, duplicate rounds, inconsistent models and versions, and incorrect worker, request or tool counts.

These are local overhead measurements. Network latency, model generation, coding quality and native rendering are outside their scope.
