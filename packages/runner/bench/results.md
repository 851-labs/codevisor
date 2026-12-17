# Harness Kit performance in Codevisor

December 17, 2026 · Apple M4 Max · 36 GiB · macOS 27.2.1 arm64 · Node 24.21.0

**Sharing a Codex worker helped when opening several chats in one workspace.** Across four chats, sharing reduced median time to first text for chats 2–4 by 23.7% through the Codevisor server and reduced the sum of direct worker RSS by 72.9%. The first chat still paid the startup cost. Switching transports alone produced no consistent speedup.

Use dedicated workers when chats need independent crash recovery. Keep sharing opt-in for compatible chats. One shared process failure interrupts all its active turns. The next explicit prompt can resume each saved thread separately.

## Codevisor server

Median milliseconds through HTTP and WebSocket with four chats, 60 trials per variant for Codex and 30 for each other agent. Each trial uses a fresh workspace and real CLI processes. First and additional include chat creation and connection. Warm starts with a follow-up prompt. Batch ends when all four simultaneous replies finish. The p95 column shows the slower end of the additional-chat distribution.

| Agent           | Transport  |  First | Additional | Additional p95 |  Warm |  Batch | Worker MiB |
| --------------- | ---------- | -----: | ---------: | -------------: | ----: | -----: | ---------: |
| Codex           | Existing   | 247.74 |     233.00 |         460.76 | 36.28 | 105.54 |        498 |
| Codex           | Kit        | 250.69 |     231.04 |         593.28 | 35.94 | 103.99 |        496 |
| Codex           | Kit shared | 251.81 |     177.69 |         410.86 | 36.05 |  97.04 |        135 |
| Claude Code     | Existing   | 139.47 |     134.61 |         142.24 | 30.72 |  88.81 |        542 |
| Claude Code     | Kit        | 138.37 |     134.00 |         140.29 | 30.58 |  85.64 |        542 |
| Gemini CLI      | Existing   | 654.83 |     579.66 |         690.46 | 31.20 |  83.23 |       1202 |
| Gemini CLI      | Kit        | 646.47 |     576.33 |         692.39 | 31.41 |  83.47 |       1203 |
| OpenCode ACP    | Existing   | 715.18 |     492.51 |         506.60 | 44.35 | 114.81 |        581 |
| OpenCode ACP    | Kit        | 721.39 |     490.97 |         500.99 | 44.81 | 117.52 |        582 |
| Antigravity ACP | Existing   | 173.14 |     161.24 |         168.84 | 42.13 | 102.37 |        853 |
| Antigravity ACP | Kit        | 175.48 |     161.92 |         169.50 | 41.72 | 104.14 |        852 |

Each transport ran in separate blocks with a server restart and warm-up between blocks. For Claude Code, 15 existing trials ran on either side of 30 Kit trials. For the three ACP agents, 15 Kit trials ran on either side of 30 existing trials. Slow outliers make tail comparisons uncertain. RSS is a single sample of direct workers after the batch. Shared pages can be counted more than once. Codevisor, the runner and any worker descendants are excluded here.

The Codex gain came from creating and connecting another chat. That step fell from 126.5 to 59.4 ms. From prompt submission to first text in those same new chats, the medians were 105.9 and 118.9 ms. Setup and prompt times are separate medians, so their sum can differ from the end-to-end median.

For four chats opened in sequence, the median sum of the four initial waits was 1002.8 ms with the existing provider, 982.4 ms with Kit and 828.6 ms with sharing. Each sum includes only the four intervals up to first text.

### How stable was the Codex result?

Two sets of 30 trials per variant each yielded 90 observations from chats 2–4. Set 1 ran 15 existing, 15 Kit, 30 shared, 15 Kit and 15 existing trials. Set 2 ran 30 shared, 30 Kit and 30 existing trials. Median startup gains persisted, but a few long waits after connection moved the p95 substantially.

| Transport  | Median 1 (ms) | Median 2 (ms) | p95 1 (ms) | p95 2 (ms) | Over 500 ms |
| ---------- | ------------: | ------------: | ---------: | ---------: | ----------: |
| Existing   |         233.8 |         228.9 |      473.1 |      439.4 |     7 / 180 |
| Kit        |         233.4 |         226.1 |      971.5 |      394.5 |    10 / 180 |
| Kit shared |         177.3 |         177.9 |      410.9 |      729.1 |     7 / 180 |

### Checking the ACP timings

We repeated all ACP trials after fixing turn completion when an agent disconnects. The tables above and below use the final build. The following comparison shows both server runs. The first put the existing transport at the start and end. The repeat put Kit at the start and end. Each number is the time to first text for chats 2–4 in milliseconds.

| Agent           | Earlier existing | Earlier Kit | Final existing | Final Kit |
| --------------- | ---------------: | ----------: | -------------: | --------: |
| Gemini CLI      |            633.8 |       684.2 |          579.7 |     576.3 |
| OpenCode ACP    |            490.6 |       491.4 |          492.5 |     491.0 |
| Antigravity ACP |            161.0 |       160.4 |          161.2 |     161.9 |

Gemini’s median for additional chats on Kit moved from 569.8 to 583.1 ms between the two final blocks. Across those final trials, the mean was 606.0 ms for the existing transport and 600.6 ms for Kit. After connection, the medians were 50.7 and 51.3 ms respectively.

In a separate diagnostic run of 12 four-chat trials per variant, Gemini scheduled a 100 ms retry after a project registry lock conflict in 8 of 36 additional chats on the existing transport and 21 of 36 on Kit. Median session creation took 42.2 and 42.7 ms without that retry, and 147.3 and 148.4 ms with it. The slower cases were more frequent with Kit on this machine. These blocks do not establish why the retry rate varied.

## Runner

Median milliseconds at the agent runtime, 30 paired rounds per variant, four chats. Resume includes reopening the first saved chat in a fresh runtime and prompting it. RSS here includes worker descendants.

| Agent           | Transport  |  First | Additional |  Warm | Batch | Resume | More resumes | Tree MiB |
| --------------- | ---------- | -----: | ---------: | ----: | ----: | -----: | -----------: | -------: |
| Codex           | Existing   |  92.11 |      90.15 |  8.44 | 25.66 |  95.11 |        94.38 |      430 |
| Codex           | Kit        |  91.72 |      90.07 |  8.41 | 26.08 |  95.59 |        94.26 |      430 |
| Codex           | Kit shared |  91.67 |      25.56 |  7.58 | 17.77 |  95.28 |        29.24 |      118 |
| Claude Code     | Existing   |  85.18 |      70.63 |  5.70 |  8.77 |  85.95 |        76.41 |      525 |
| Claude Code     | Kit        |  85.17 |      70.65 |  5.71 |  8.24 |  86.30 |        76.36 |      525 |
| Gemini CLI      | Existing   | 583.91 |     514.18 |  3.82 |  5.19 | 513.19 |       518.17 |     1196 |
| Gemini CLI      | Kit        | 583.27 |     513.48 |  3.84 |  5.20 | 514.02 |       517.35 |     1197 |
| OpenCode ACP    | Existing   | 651.15 |     422.13 | 17.44 | 35.71 | 415.88 |       418.10 |     2021 |
| OpenCode ACP    | Kit        | 649.78 |     422.60 | 17.37 | 35.28 | 416.84 |       416.58 |     1989 |
| Antigravity ACP | Existing   | 126.41 |     113.59 | 15.07 | 20.53 | 122.23 |       121.28 |      862 |
| Antigravity ACP | Kit        | 126.91 |     113.13 | 15.09 | 20.89 | 121.28 |       121.17 |      860 |

### Effect of sharing on Codex

Median change against the existing provider within each paired round, with a 95% bootstrap interval. Negative values indicate a reduction. These percentages can differ from the ratio of the pooled medians.

| Workload |                Additional |                    Warm |                     Batch |                  Tree RSS |
| -------- | ------------------------: | ----------------------: | ------------------------: | ------------------------: |
| Text     | -71.7% (-71.9% to -71.6%) | -9.6% (-11.3% to -8.9%) | -30.6% (-36.8% to -27.5%) | -72.5% (-72.6% to -72.5%) |
| MCP      | -64.7% (-65.1% to -64.4%) |  -7.0% (-8.0% to -5.4%) | -28.5% (-32.3% to -23.4%) | -71.9% (-71.9% to -71.8%) |

### Single chat

One chat per trial, 30 paired rounds. Each worker starts from scratch. Follow-ups use the same chat.

| Agent           | Transport  |  First |  Warm | Resume | Tree MiB |
| --------------- | ---------- | -----: | ----: | -----: | -------: |
| Codex           | Existing   |  90.88 |  7.57 |  93.88 |      108 |
| Codex           | Kit        |  91.82 |  7.64 |  93.98 |      108 |
| Codex           | Kit shared |  91.35 |  7.37 |  94.13 |      108 |
| Claude Code     | Existing   |  84.70 |  5.39 |  86.01 |      133 |
| Claude Code     | Kit        |  84.60 |  5.41 |  85.80 |      133 |
| Gemini CLI      | Existing   | 585.78 |  3.66 | 516.55 |      298 |
| Gemini CLI      | Kit        | 585.30 |  3.55 | 516.07 |      298 |
| OpenCode ACP    | Existing   | 659.64 | 16.04 | 415.99 |      491 |
| OpenCode ACP    | Kit        | 643.75 | 16.02 | 415.98 |      490 |
| Antigravity ACP | Existing   | 126.83 | 14.80 | 121.62 |      213 |
| Antigravity ACP | Kit        | 126.92 | 14.70 | 121.78 |      214 |

### Tool use

Four chats, 18 paired rounds. Every turn requires a successful echo tool call before the reply. Each chat receives a distinct gateway URL through Codevisor. The benchmark checks that tool calls reach the right chat, including after a restart. OpenCode calls the tool through Code Mode.

| Agent           | Transport  |  First | Additional |  Warm | Batch | Resume | Tree MiB |
| --------------- | ---------- | -----: | ---------: | ----: | ----: | -----: | -------: |
| Codex           | Existing   | 100.06 |      99.45 | 14.88 | 37.35 | 101.67 |      462 |
| Codex           | Kit        |  99.54 |      99.51 | 15.04 | 37.37 | 101.40 |      462 |
| Codex           | Kit shared | 100.34 |      34.90 | 13.93 | 26.83 | 101.18 |      130 |
| Claude Code     | Existing   | 111.60 |      96.74 | 11.87 | 16.88 | 115.32 |      568 |
| Claude Code     | Kit        | 111.44 |      96.32 | 11.89 | 16.79 | 115.82 |      567 |
| Gemini CLI      | Existing   | 618.06 |     548.82 |  9.04 | 11.47 | 550.95 |     1243 |
| Gemini CLI      | Kit        | 616.75 |     548.51 |  9.03 | 11.72 | 549.98 |     1243 |
| OpenCode ACP    | Existing   | 724.25 |     480.25 | 31.25 | 49.99 | 474.16 |     2140 |
| OpenCode ACP    | Kit        | 711.46 |     480.02 | 31.26 | 51.13 | 474.24 |     2141 |
| Antigravity ACP | Existing   | 136.56 |     122.55 | 24.25 | 31.12 | 137.13 |      885 |
| Antigravity ACP | Kit        | 136.43 |     123.23 | 24.38 | 31.39 | 137.00 |      884 |

### Cancellation

Two chats, 12 paired rounds. While one partial reply is held open, its peer must finish. Cancel measures time from the interrupt request to the original terminal result. All measured runtimes reported that they were reusable.

| Agent           | Transport  | Peer first text | Cancel | Cancel p95 |
| --------------- | ---------- | --------------: | -----: | ---------: |
| Codex           | Existing   |            8.66 |   3.50 |       3.94 |
| Codex           | Kit        |            8.34 |   3.53 |       3.78 |
| Codex           | Kit shared |            7.88 |   3.28 |       5.14 |
| Claude Code     | Existing   |            5.84 |   2.14 |       2.61 |
| Claude Code     | Kit        |            5.67 |   2.45 |       2.72 |
| Gemini CLI      | Existing   |            3.80 |   2.12 |       2.50 |
| Gemini CLI      | Kit        |            3.76 |   2.18 |       2.48 |
| OpenCode ACP    | Existing   |           21.45 |   6.38 |       6.90 |
| OpenCode ACP    | Kit        |           22.92 |   6.52 |       7.59 |
| Antigravity ACP | Existing   |           14.74 |   2.94 |       3.27 |
| Antigravity ACP | Kit        |           14.73 |   2.92 |       3.14 |

## Scope

The [benchmark guide](./README.md) gives the commands, assertions and sampling method. The 1,410 measured trials covered 17,778 prompts, 3,960 tool calls, 216 tool lookups and 2,190 title requests. The CLIs received deterministic local replies. These figures measure integration overhead and exclude model inference, internet latency and rendering. Compare transports within the same agent. The existing and Kit variants use the same Codevisor checkout, including the same cancellation and process exit fixes. Model IDs below describe the replay configuration.

| Agent           | CLI     | Text model ID            |
| --------------- | ------- | ------------------------ |
| Codex           | 0.178.0 | `gpt-6.3-astra`          |
| Claude Code     | 2.1.351 | `claude-sonnet-4-6`      |
| Gemini CLI      | 0.74.0  | `gemini-2.5-flash`       |
| OpenCode ACP    | 2.5.1   | `bench`                  |
| Antigravity ACP | 1.5.32  | `gemini-3.1-pro-preview` |

Codevisor owns session state in both variants. Kit provides native clients and optional Codex pooling. The comparison does not exercise Kit’s high-level session manager. For OpenCode and Antigravity the control is Codevisor’s ACP transport using the same executable and protocol as Kit. The default HTTP and direct integrations are outside this comparison.
