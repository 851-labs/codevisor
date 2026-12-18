# Measuring Harness Kit in Codevisor

[Results](./results.md) · [Try the adapters](../../adapter-harness-kit/README.md)

Compare the following configurations in the same checkout. The app always runs its normal agent-specific controls and event translation. A local Rust server checks input history and streams deterministic replies to real CLIs.

| Label                  | Transport and lifetime                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `regular`              | Codevisor's existing providers and lifecycle.                                                                             |
| `kit`                  | Kit's managed providers with their native configurations. Codex runs a dedicated worker per chat.                         |
| `shared`               | Same manager with compatible Codex threads sharing one app-server.                                                        |
| `wire` / `shared-wire` | Runner-only controls using the same transports and worker topology as `kit` / `shared`, with session management disabled. |

Each measured trial includes lifecycle counters. A managed trial must show exactly one native start per new chat, one dispatch per input and the expected releases and closes. A control must have no Kit session events. The report rejects an unexpected resume or an incomplete trial. Counters exclude prompt text, credentials and native IDs.

## Before running

Use Node 24, Bun, Rust 1.88 or newer, the native CLIs on PATH and the [matching Kit checkout](https://github.com/851-labs/lil-harness-kit/tree/51613bac8d7f09ed15178c03165be30290752faa). That checkout supplies the Rust replay server. Bun installs the SDK from the Codevisor lockfile and patch.

Run from the Codevisor root on an otherwise idle macOS machine. These commands assume a fresh output directory.

```sh
export KIT=../lil-harness-kit
bun install --frozen-lockfile
bun run --cwd packages/runner build
node --test packages/runner/bench/*.test.mjs
mkdir -p tmp/kit-results
```

## Runner

Each invocation measures one agent with one workload. The arguments are the checkout, round count, agent ID, chat counts, workload and optional control. One warm-up round is discarded per chat count. Two configurations alternate order. Three rotate through all six permutations. Progress goes to standard error and one JSON object per measured trial goes to standard output.

```sh
export CODEVISOR_HARNESS_KIT=acp-agents
measure() {
  node --disable-warning=CLAUDE_SDK_CAN_USE_TOOL_SHADOWED \
    packages/runner/bench/harness-kit.mjs "$KIT" "$3" "$1" "$4" "$2" "$5" \
    > "tmp/kit-results/$1-$2-$5.jsonl"
}
for agent in codex claude-code antigravity opencode antigravity-acp opencode-acp gemini; do
  measure "$agent" text 30 1,4 regular
  measure "$agent" text 30 4 wire
  measure "$agent" mcp 18 4 regular
  measure "$agent" cancel 12 2 regular
  measure "$agent" idle 18 4 regular
done
measure codex text 30 4 shared-wire
node packages/runner/bench/report.mjs tmp/kit-results/*.jsonl > tmp/kit-report.json
```

| Workload | What a trial does                                                                                                                                                                                                                                                                  |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text     | Open chats sequentially in a single directory. Send two follow-ups per chat, then prompt all chats concurrently. Close the runtime and restore each saved ID for turn five.                                                                                                        |
| MCP      | Repeat the text workload with one validated echo tool call per turn. Each chat gets a distinct HTTP gateway. The test rejects misrouted, repeated or missing tool calls.                                                                                                           |
| Cancel   | Hold a partial reply, complete a follow-up on a peer and interrupt the held turn. Require one cancelled result carrying the original turn ID and the same reuse decision as the control.                                                                                           |
| Idle     | Open four chats and complete one turn each. Set Kit's idle cap to one with no timer. Sample memory, prompt the newest chat again, then wake the three older chats. Require three resumes, eight total dispatches and zero duplicate inputs. The control uses its normal retention. |

The idle workload deliberately applies pressure. It does not measure the defaults. The other workloads retain the configured policies. The idle measurement includes initial worker release. Waking a chat includes the time to resume its saved history.

Codex emits one title request per new chat. After timing the batch, the server benchmark allows up to 30 seconds for those background requests, matching the adapter's title timeout. The proxy checks titles separately and handles tool discovery. Claude's proxy strips known CLI metadata from user messages while preserving unrelated text for rejection. The command suppresses the Claude SDK warning about Codevisor's default permission mode.

The native OpenCode v2 trial uses HTTP. Chats share one server unless separate tool endpoints require distinct ones. The control closes its default server pool after measurements so an idle timer cannot carry a process into the next trial. Native Antigravity uses its [Gemini API mode](https://antigravity.google/docs/gemini-api/) with an isolated settings file, a dummy key and a loopback endpoint. The benchmark verifies its trailing newline. Both agents are also measured over ACP, separately from the native paths.

## Server

This test uses the real macOS development server, runner, database and HTTP and WebSocket endpoints. Build the dev app with `bun run dev` once and stop it before using `--reuse-macos-build`. Use a disposable worktree and keep other chats closed. Run one block at a time and stop the dev process between variants. Set `CODEVISOR_DEV_BENCHMARK=1` in the dev terminal to run the same server without opening the Mac window. This keeps the measured process independent of the window and its background requests.

In the dev terminal, enable a [runner probe](./manager-probe.mjs) in every configuration, including the control. It subscribes to the runner's diagnostics channel before startup and writes aggregate counts at session close. Use this environment only for the local benchmark.

```sh
export CODEVISOR_DEV_BENCHMARK=1
export NODE_OPTIONS="--import=file://$PWD/packages/runner/bench/manager-probe.mjs"
```

### Codex

Initialize a disposable profile once. The parent shell runs the benchmark. A second terminal at the same checkout runs Codevisor.

```sh
node packages/runner/bench/server.mjs --init > tmp/kit-codex-home
export CODEX_HOME="$(cat tmp/kit-codex-home)"
```

In the dev terminal, repeat the export and start the desired variant. For `regular`, `kit` or `shared` use `acp-agents`, `1,acp-agents` or `1,codex-shared,acp-agents`, respectively.

```sh
export CODEX_HOME="$(cat tmp/kit-codex-home)"
env -u OPENAI_API_KEY -u CODEX_API_KEY CODEVISOR_HARNESS_KIT=1,codex-shared,acp-agents \
  bun run dev --reuse-macos-build
```

In the benchmark terminal, set `URL` to the local address printed by the dev runner. Match the variant to the dev launch. The last two numbers are the block size and completed round count for this variant.

```sh
node packages/runner/bench/server.mjs "$KIT" "$URL" shared 10 0 \
  > tmp/kit-results/server-codex-shared-0.jsonl
```

Before sending a prompt, this test checks the worktree, default profile, absence of saved Codex credentials, isolated worker files and expected process count. It serves Codex’s own bundled model catalog.

### Claude Code, Gemini CLI, OpenCode and Antigravity

Create a separate disposable dev profile. It looks up the CLIs on PATH once. The profile contains short shell launchers, a disposable database and per-agent settings. Keep this environment local to the benchmark terminals.

```sh
node packages/runner/bench/server.mjs --init-agents > tmp/kit-agent-home
export REPLAY_HOME="$(cat tmp/kit-agent-home)"
```

In the dev terminal, start a block. Use `acp-agents` for the control and `1,acp-agents` for Kit.

```sh
(
  . "$(cat tmp/kit-agent-home)/dev-env"
  CODEVISOR_HARNESS_KIT=1,acp-agents bun run dev --reuse-macos-build
)
```

In the benchmark terminal, set `URL` to this instance’s address and run one block per installed agent. Use a distinct filename and offset for each block. Choose a fresh offset for a new block of the same agent and variant.

```sh
for agent in claude-code gemini opencode-acp antigravity-acp opencode antigravity; do
  node packages/runner/bench/server.mjs "$KIT" "$URL" kit 5 0 "$agent" \
    > "tmp/kit-results/server-$agent-kit-0.jsonl"
done
```

Claude Code requires a managed account. The benchmark creates or reuses a profile named `Isolated replay` in the disposable instance and refreshes its status through the local CLI. No real login is needed.

Each launcher replaces its environment with the trial’s isolated home, loopback endpoint and dummy credentials. It runs the original executable with its original arguments. The benchmark checks the server PID, the dev launcher’s transport setting and the launched workers before prompting. Shell launch and the SDK’s normal startup are included in both variants. If your shell puts another executable first, fix PATH and restart the dev instance before trying again.

The native OpenCode server uses the temporary password supplied by the Codevisor process. Each chat gets its own gateway. The control may take a minute to drain its idle server pool after a trial. The native Antigravity launcher checks that the CLI uses the disposable Gemini directory and passes the local gateway credentials. Neither launcher inherits the caller’s model credentials.

For Codex, run six blocks of ten trials per configuration, rotating through the six orderings. For the other clients, run six blocks of five trials per configuration, alternating which configuration runs first. Every invocation discards a warm-up. Give each file a unique name and carry the offset forward per agent and configuration. Run the report command again with the complete set.

### Matching the pause between OpenCode trials

Closing the last chat starts the original OpenCode server’s 60-second idle timer. Kit stops the server on the last release. This changes the time between trials even though teardown is outside the measured interval.

To check the effect, repeat the native OpenCode test with three configurations. Use the normal control, Kit, and Kit with `CODEVISOR_BENCH_REST_MS=60000` set **only in the benchmark terminal**. The benchmark adds that pause after the warm-up and between trials. It records the extra delay on each measured row. Use fresh dev instances and distinct output directories.

```sh
mkdir -p tmp/kit-rest/{regular,kit,rest}
CODEVISOR_BENCH_REST_MS=60000 node packages/runner/bench/server.mjs "$KIT" "$URL" kit 5 0 opencode \
  > tmp/kit-rest/rest/server-opencode-kit-0.jsonl
```

Run six blocks of five trials per configuration. Rotate through all six orderings and increase the offset by five for each new block. Compare each Kit series with the same control. Keep these files separate from the main results.

```sh
for series in kit rest; do
  node packages/runner/bench/report.mjs tmp/kit-rest/regular/*.jsonl "tmp/kit-rest/$series"/*.jsonl \
    > "tmp/kit-rest/$series.json"
done
```

### Worker loss

This separate check stops **one disposable test worker**. Start the dedicated `kit` variant with the same isolated profile and probe as above. Take the test server PID from that profile’s `data/server-port.json`. For Codex, use `tmp/.codevisor/data/server-port.json`. Confirm that it belongs to the test instance and supply it explicitly. Keep the output apart from the timed trials.

```sh
export TEST_DEV_PID=<verified-server-pid>
for phase in idle inflight; do
  node packages/runner/bench/server.mjs "$KIT" "$URL" kit 1 0 gemini "$phase"
done
```

Repeat for the other agents in their corresponding profiles. The [probe](./worker-loss.mjs) first checks for two separate workers owned by the isolated run. It records the first worker when it is alone and rechecks both identities before stopping it. The peer must keep its original process and complete its next turn.

- **Idle** checks that the next prompt reopens the same conversation and its history exactly once.
- **In flight** waits for a text patch, stops the worker, and requires one terminal event on the original turn. For Claude Code, the probe waits for the input ID to reach the trial's transcript before stopping the worker. The proxy accepts a single recovery continuation only after checking the preceding history and the exact number of user inputs. Other agents must end the interrupted turn with a harness failure.
- **Before save** uses `claude-code early` as the last two arguments. It stops the process on the first text patch and confirms that the interrupted input was absent from disk. The original turn must fail once, without a continuation or a replacement worker. If the CLI already saved the prompt, the probe rejects the run.

## Reading the output

- First text starts at chat creation or resume, so deferred startup counts. Additional chats are the second through fourth in a four-chat trial. Warm latency starts at prompt submission. Batch time runs from the first concurrent submission until all chats finish.
- Server trials use four chats, one warm follow-up each and a concurrent third turn. New chat latency adds HTTP creation and connection to prompt submission through the first nonempty WebSocket text patch. Transcript verification, WebSocket setup, process inspection and UI rendering are outside the timer. Each trial archives the workspace, closes its workers and deletes its test chats and project.
- RSS is a single `ps` sample after the concurrent batch, while cancellation is pending or after idle eviction. Runner measurements include worker descendants. Server measurements cover direct worker processes. These figures exclude the parent application and can count shared pages more than once.
- The report pools observations for medians and p95. For each runner round it compares the variant’s median to the control median, then takes the median percentage change across rounds. The 95% interval resamples whole rounds 5,000 times with a fixed seed. Negative change indicates a reduction. Server variants run in separate blocks, so the report omits paired intervals for them.
- Use one JSONL file per block and unique, contiguous round numbers starting at 1 for each variant. Re-run the report command with all completed files. It rejects missing variants, gaps, duplicate rounds, inconsistent models and versions, and incorrect worker, request or tool counts.

These are local overhead measurements. Network latency, model generation, coding quality and native rendering are outside their scope.
