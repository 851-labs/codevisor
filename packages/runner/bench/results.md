# Codevisor with the Harness Kit session manager

December 17, 2026 · Apple M4 Max · 36 GiB · macOS 27.2.1 arm64 · Node 24.21.0

**Opening several compatible Codex chats is faster with one shared app-server.** The second through fourth chats reached their first text in 176.4 ms, down from 228.7 ms. Direct worker RSS fell from 497 to 135 MiB. The warm median moved from 33.5 to 33.1 ms. A shared worker failure can interrupt all of its active chats. Use dedicated workers when isolation matters more.

Across the five agents, median warm follow-ups changed by less than 1 ms through the server. Enabling the manager alone showed no consistent warm latency benefit. Native OpenCode had a small but repeatable cost when opening additional chats.

All configurations use the same Codevisor build. **Existing** uses Codevisor’s original lifecycle. **Kit** routes live sessions through the SDK. **Kit shared** enables a shared Codex app-server for compatible conversations. All agents use their usual Codevisor controls. The two extra ACP entries use the same executables as native OpenCode and Antigravity.

These are overhead measurements with real CLI processes and deterministic replies on loopback. They exclude inference, real network delays and UI rendering. Timings are in milliseconds. Tables show medians unless marked p95. RSS is sampled worker memory in MiB. [Reproduce the runs](./README.md) · [Try the integration](../../adapter-harness-kit/README.md)

## Through the Codevisor server

Each trial opened four chats in a workspace, sent one warm follow-up per chat and prompted all four together. First and additional chat times include creation, connection and time to the first WebSocket text patch. Batch ends on the last terminal event. The RSS sample covers direct children of the runner.

| Agent           | Path       |  First | Additional |  Warm | Warm p95 |  Batch | Workers |  RSS |
| --------------- | ---------- | -----: | ---------: | ----: | -------: | -----: | ------: | ---: |
| Codex           | Existing   | 246.09 |     228.66 | 33.48 |    38.82 |  94.28 |       4 |  497 |
| Codex           | Kit        | 241.26 |     222.03 | 33.25 |    39.43 |  92.92 |       4 |  496 |
| Codex           | Kit shared | 239.16 |     176.44 | 33.05 |    38.00 |  88.06 |       1 |  135 |
| Claude Code     | Existing   | 119.86 |     114.44 | 26.31 |    31.19 |  73.50 |       4 |  541 |
| Claude Code     | Kit        | 119.99 |     115.70 | 26.87 |    32.77 |  72.18 |       4 |  542 |
| Gemini CLI      | Existing   | 599.43 |     514.75 | 27.82 |    31.85 |  67.91 |       4 | 1197 |
| Gemini CLI      | Kit        | 610.03 |     521.71 | 27.90 |    32.97 |  67.07 |       4 | 1196 |
| OpenCode        | Existing   | 684.98 |     374.65 | 41.44 |    45.66 |  96.41 |       4 | 1501 |
| OpenCode        | Kit        | 691.95 |     388.83 | 40.68 |    46.03 |  96.10 |       4 | 1546 |
| Antigravity     | Existing   | 174.36 |     169.10 | 53.06 |    62.40 |  96.93 |       4 |  878 |
| Antigravity     | Kit        | 173.00 |     168.87 | 52.87 |    63.69 |  96.54 |       4 |  881 |
| OpenCode ACP    | Existing   | 729.63 |     469.06 | 41.22 |    46.21 | 103.69 |       4 |  585 |
| OpenCode ACP    | Kit        | 724.87 |     471.52 | 41.20 |    44.53 | 102.68 |       4 |  585 |
| Antigravity ACP | Existing   | 164.54 |     148.14 | 36.58 |    44.12 |  95.34 |       4 |  855 |
| Antigravity ACP | Kit        | 164.86 |     148.25 | 36.81 |    45.65 |  91.24 |       4 |  856 |

Codex ran six ten-trial blocks per path with every ordering. Other agents ran six five-trial blocks per path, alternating which path came first. Every block discarded its own warm-up. The server restarts between paths, so its samples are unpaired. Small differences can reflect variation across blocks.

### Where Codex saved time

With one shared worker, creating and connecting chats 2–4 took roughly half as long. Once connected, their prompts took about the same time to reach first text. Each column has its own median, so the setup and prompt columns need not add up to the overall value. The last column sums the initial waits for all four chats within each trial, then takes the median.

| Path       | Setup | Prompt | Overall | Overall p95 | Over 500 ms | Four chats |
| ---------- | ----: | -----: | ------: | ----------: | ----------: | ---------: |
| Existing   | 108.7 |  118.4 |   228.7 |       466.9 |     5 / 180 |      987.4 |
| Kit        | 109.0 |  111.3 |   222.0 |       472.5 |     6 / 180 |      946.4 |
| Kit shared |  55.5 |  121.0 |   176.4 |       292.0 |     4 / 180 |      806.8 |

All six shared blocks had a lower median for chats 2–4 (170.0–183.0 ms) than any existing block (222.5–233.8 ms). Even with sharing, four additional chats took over half a second.

### Stability across server blocks

Each cell shows the range of the six block medians. This makes isolated slow blocks visible.

| Agent           | Existing warm |    Kit warm | Existing batch |     Kit batch |
| --------------- | ------------: | ----------: | -------------: | ------------: |
| Codex           |   32.56–34.44 | 32.39–34.72 |   92.22–100.63 |  90.95–100.35 |
| Claude Code     |   25.75–28.88 | 26.68–27.04 |    70.53–77.33 |   70.80–73.86 |
| Gemini CLI      |   26.95–29.96 | 27.11–28.61 |    64.44–78.64 |   62.80–72.88 |
| OpenCode        |   40.35–42.30 | 40.18–41.47 |   94.27–102.52 |   94.44–97.32 |
| Antigravity     |   52.22–55.11 | 52.52–53.32 |   94.58–113.81 |   93.06–98.57 |
| OpenCode ACP    |   40.54–43.60 | 40.39–42.13 |   98.16–112.46 | 100.95–105.61 |
| Antigravity ACP |   35.01–39.28 | 36.00–42.01 |    90.60–99.94 |   87.43–97.45 |

With sharing, the Codex block medians were 32.66–33.55 ms for a warm follow-up and 84.66–91.52 ms for a batch.

### Native OpenCode startup

In the main test, additional chats took 388.8 ms with Kit and 374.6 ms with the existing provider. The existing server pool takes about 60 seconds to release an unused worker. Kit stops it on the last release. That wait sits outside the timing window, but the host has more time to cool down between trials.

We ran a separate [90-trial check](./README.md#matching-the-pause-between-opencode-trials). Each configuration ran six blocks of five trials with all six run orders. The third configuration adds a 60-second pause after warm-up and between Kit trials. Each column gives the median over its own observations, except for p95.

| Configuration  |  First | Additional setup | Additional prompt | Additional overall | Additional p95 |  Warm |  Batch |
| -------------- | -----: | ---------------: | ----------------: | -----------------: | -------------: | ----: | -----: |
| Existing       | 707.95 |           361.96 |             54.18 |             412.66 |         424.64 | 42.73 | 103.46 |
| Kit            | 716.44 |           367.09 |             54.63 |             421.92 |         455.86 | 42.94 | 102.99 |
| Kit with pause | 753.54 |           365.14 |             54.73 |             417.96 |         453.94 | 42.92 | 106.22 |

The additional-chat gap narrowed from 9.3 to 5.3 ms with the pause. The p95 stayed roughly 30 ms higher in both Kit runs. The first chat also took longer with the pause. The existing path itself shifted between experiments. Compare configurations within each test and treat the cause of the remaining difference as unresolved.

## Inside the runner

Here the benchmark calls the Codevisor runtime directly. The sample includes worker descendants. Each text comparison ran 30 balanced rounds. Each round used fresh sessions. Resume is the time to first text on the first restored conversation in a new runtime. All saved IDs must resume.

### One chat

| Agent           | Path       |  First |  Warm | Warm p95 | Resume | RSS |
| --------------- | ---------- | -----: | ----: | -------: | -----: | --: |
| Codex           | Existing   |  82.89 |  6.79 |     7.82 |  79.55 | 108 |
| Codex           | Kit        |  82.85 |  6.94 |     7.79 |  79.57 | 108 |
| Codex           | Kit shared |  83.11 |  7.00 |     7.60 |  79.66 | 108 |
| Claude Code     | Existing   |  73.86 |  4.83 |     5.50 |  74.84 | 133 |
| Claude Code     | Kit        |  74.68 |  4.93 |     5.54 |  75.33 | 133 |
| Gemini CLI      | Existing   | 637.47 |  3.17 |     3.79 | 469.21 | 297 |
| Gemini CLI      | Kit        | 637.49 |  3.12 |     3.64 | 471.11 | 297 |
| OpenCode        | Existing   | 614.61 | 12.70 |    13.44 | 360.84 | 348 |
| OpenCode        | Kit        | 618.67 | 12.66 |    14.54 | 361.32 | 346 |
| Antigravity     | Existing   | 279.58 | 31.41 |    42.04 | 278.92 | 223 |
| Antigravity     | Kit        | 278.37 | 31.38 |    42.25 | 280.82 | 222 |
| OpenCode ACP    | Existing   | 669.19 | 16.64 |    28.67 | 405.49 | 501 |
| OpenCode ACP    | Kit        | 668.81 | 16.73 |    26.26 | 405.15 | 506 |
| Antigravity ACP | Existing   | 116.29 | 13.51 |    17.30 | 111.13 | 212 |
| Antigravity ACP | Kit        | 116.91 | 13.50 |    16.96 | 110.91 | 210 |

### Four chats

| Agent           | Path       |  First | Additional |  Warm | Batch | Resume | Workers |  RSS |
| --------------- | ---------- | -----: | ---------: | ----: | ----: | -----: | ------: | ---: |
| Codex           | Existing   |  81.66 |      75.16 |  7.45 | 26.08 |  77.60 |       4 |  430 |
| Codex           | Kit        |  81.81 |      75.30 |  7.53 | 24.92 |  77.88 |       4 |  430 |
| Codex           | Kit shared |  82.58 |      23.37 |  6.34 | 16.39 |  77.99 |       1 |  118 |
| Claude Code     | Existing   |  73.68 |      61.77 |  5.16 |  8.72 |  76.02 |       4 |  525 |
| Claude Code     | Kit        |  74.23 |      62.10 |  5.39 |  9.07 |  76.08 |       4 |  527 |
| Gemini CLI      | Existing   | 635.59 |     468.41 |  3.58 |  4.84 | 466.85 |       4 | 1194 |
| Gemini CLI      | Kit        | 635.42 |     468.63 |  3.59 |  4.91 | 467.68 |       4 | 1193 |
| OpenCode        | Existing   | 616.90 |      23.06 | 11.93 | 48.69 | 361.71 |       1 |  393 |
| OpenCode        | Kit        | 616.92 |      23.10 | 11.90 | 49.30 | 362.13 |       1 |  392 |
| Antigravity     | Existing   | 281.39 |     126.71 | 31.68 | 32.07 | 282.65 |       4 |  903 |
| Antigravity     | Kit        | 281.68 |     127.20 | 31.66 | 32.12 | 282.66 |       4 |  903 |
| OpenCode ACP    | Existing   | 669.83 |     414.30 | 17.05 | 36.71 | 409.00 |       4 | 2024 |
| OpenCode ACP    | Kit        | 673.62 |     414.07 | 17.01 | 36.43 | 408.92 |       4 | 2030 |
| Antigravity ACP | Existing   | 115.33 |     103.80 | 13.75 | 20.62 | 110.44 |       4 |  865 |
| Antigravity ACP | Kit        | 115.12 |     103.87 | 13.80 | 20.30 | 110.25 |       4 |  864 |

### Cost of session management

Each pair uses the same transport and process layout. Only the manager is toggled. The table gives the median change from the unmanaged path and a 95% bootstrap interval in brackets. It resamples whole rounds 5,000 times. Negative change means less time. An interval containing zero leaves the direction uncertain. Treat isolated differences across many metrics as exploratory.

| Agent           | Warm without | Warm with |             Warm change |             Batch change |
| --------------- | -----------: | --------: | ----------------------: | -----------------------: |
| Codex           |         7.48 |      7.51 | +0.14% [-0.69%, +2.09%] |  -1.65% [-8.52%, +8.92%] |
| Claude Code     |         5.39 |      5.38 | +0.60% [-0.87%, +0.96%] |  -1.36% [-5.30%, +5.08%] |
| Gemini CLI      |         3.60 |      3.59 | -0.03% [-1.53%, +1.25%] |  +1.53% [-1.33%, +4.40%] |
| OpenCode        |        11.99 |     11.98 | +0.12% [-1.91%, +1.36%] |  -0.44% [-2.49%, +1.94%] |
| Antigravity     |        31.59 |     31.67 | +0.13% [-0.22%, +0.50%] | -0.25% [-22.90%, +0.61%] |
| OpenCode ACP    |        17.12 |     17.12 | -0.13% [-0.78%, +0.75%] |  +0.01% [-1.34%, +2.74%] |
| Antigravity ACP |        13.66 |     13.69 | -0.10% [-1.60%, +0.63%] |  -1.04% [-5.27%, +2.87%] |
| Codex shared    |         6.45 |      6.46 | +0.64% [-1.45%, +2.10%] | +0.38% [-4.97%, +12.20%] |

For all eight comparisons the warm interval includes zero. The median paired changes range from −0.13% to +0.64%. These tests cannot establish a consistent warm latency improvement from the manager itself. For example, Claude Code went from 5.16 to 5.39 ms when switching the full implementation. With the transport held constant the pooled medians were 5.39 and 5.38 ms.

OpenCode’s native server can share a worker when the launch settings match. In the four-chat runner text trial it used one worker and 392 MiB under Kit, compared with four and 2,030 MiB via ACP. Each private tool gateway required a distinct native server in the tool and development server trials. The server test counts direct worker RSS only, so it excludes the private servers behind ACP clients. Antigravity’s ACP path had a faster warm median than native. Native also exercised the selected high reasoning level. Use the protocol that supports the controls the chat needs.

### Tool use

Every prompt invoked an MCP echo tool exactly once. Each of the four chats had its own gateway. The benchmark checked the chat, tool input and final reply across 18 rounds per path.

| Agent           | Path       |  First | Additional |  Warm | Batch | Resume |  RSS |
| --------------- | ---------- | -----: | ---------: | ----: | ----: | -----: | ---: |
| Codex           | Existing   |  88.11 |      83.69 | 13.03 | 34.93 |  83.80 |  462 |
| Codex           | Kit        |  88.58 |      83.46 | 12.84 | 36.18 |  83.63 |  461 |
| Codex           | Kit shared |  87.79 |      31.63 | 11.85 | 24.40 |  83.86 |  130 |
| Claude Code     | Existing   |  96.11 |      83.62 | 10.53 | 16.13 | 101.08 |  568 |
| Claude Code     | Kit        |  96.55 |      83.91 | 10.77 | 15.96 | 100.50 |  567 |
| Gemini CLI      | Existing   | 659.96 |     494.19 |  8.02 | 10.63 | 495.96 | 1236 |
| Gemini CLI      | Kit        | 661.88 |     494.00 |  8.10 | 10.66 | 496.51 | 1237 |
| OpenCode        | Existing   | 653.84 |     362.65 | 27.60 | 48.59 | 396.33 | 1645 |
| OpenCode        | Kit        | 652.85 |     362.48 | 27.21 | 47.86 | 395.38 | 1622 |
| Antigravity     | Existing   | 317.18 |     153.47 | 30.85 | 56.79 | 320.58 | 1306 |
| Antigravity     | Kit        | 316.75 |     153.90 | 30.85 | 56.93 | 314.19 | 1309 |
| OpenCode ACP    | Existing   | 724.71 |     456.38 | 30.93 | 48.19 | 448.92 | 2147 |
| OpenCode ACP    | Kit        | 721.26 |     456.63 | 31.11 | 48.75 | 448.28 | 2144 |
| Antigravity ACP | Existing   | 122.42 |     111.34 | 21.97 | 30.23 | 122.60 |  888 |
| Antigravity ACP | Kit        | 122.57 |     111.24 | 22.12 | 29.82 | 123.82 |  885 |

### Cancellation

One worker streamed a partial reply while another chat completed a follow-up. Codevisor then interrupted the pending turn. Across 12 rounds per path the benchmark checked a single cancellation, the original turn ID and the same reuse decision as the control.

| Agent           | Path       | Peer first text | Cancel | Cancel p95 | RSS |
| --------------- | ---------- | --------------: | -----: | ---------: | --: |
| Codex           | Existing   |            7.57 |   3.05 |       4.38 | 213 |
| Codex           | Kit        |            7.81 |   3.17 |       3.29 | 214 |
| Codex           | Kit shared |            6.98 |   2.94 |       3.09 | 110 |
| Claude Code     | Existing   |            5.00 |   2.00 |       2.16 | 262 |
| Claude Code     | Kit        |            5.13 |   2.05 |       2.21 | 263 |
| Gemini CLI      | Existing   |            3.25 |   1.86 |       1.92 | 550 |
| Gemini CLI      | Kit        |            3.21 |   1.93 |       2.03 | 550 |
| OpenCode        | Existing   |           17.95 |   3.99 |       4.71 | 347 |
| OpenCode        | Kit        |           17.68 |   3.75 |       4.43 | 341 |
| Antigravity     | Existing   |           31.63 |  24.84 |      26.77 | 440 |
| Antigravity     | Kit        |           31.72 |  24.85 |      25.98 | 435 |
| OpenCode ACP    | Existing   |           20.29 |   6.00 |       6.17 | 980 |
| OpenCode ACP    | Kit        |           20.82 |   6.09 |       6.61 | 988 |
| Antigravity ACP | Existing   |           13.25 |   2.70 |       4.09 | 410 |
| Antigravity ACP | Kit        |           13.20 |   2.73 |       3.00 | 411 |

### Idle pressure

This is a stress test. Kit retains just the most recent of four idle conversations. The control keeps its normal policy. This test overrides Kit’s defaults to measure the trade-off between memory and wake time. After sampling RSS, the benchmark prompts the newest chat, then wakes the three older ones. Each Kit trial must log exactly three native resumes and eight prompt dispatches. Each path ran 18 rounds.

| Agent           | Path       | Newest |  Older | Older p95 | Workers |  RSS |
| --------------- | ---------- | -----: | -----: | --------: | ------: | ---: |
| Codex           | Existing   |   8.50 |   7.45 |      8.44 |       4 |  422 |
| Codex           | Kit        |   7.91 |  75.74 |     76.73 |       1 |  106 |
| Codex           | Kit shared |   8.18 |  25.26 |     26.18 |       1 |  112 |
| Claude Code     | Existing   |   5.71 |   5.44 |      5.98 |       4 |  518 |
| Claude Code     | Kit        |   5.52 |  67.38 |     70.55 |       1 |  130 |
| Gemini CLI      | Existing   |   4.42 |   3.67 |      4.57 |       4 | 1096 |
| Gemini CLI      | Kit        |   4.32 | 464.65 |    473.67 |       1 |  274 |
| OpenCode        | Existing   |  13.89 |  12.95 |     16.93 |       1 |  352 |
| OpenCode        | Kit        |  13.57 |  19.06 |     24.19 |       1 |  350 |
| Antigravity     | Existing   |  32.03 |  31.83 |     41.98 |       4 |  836 |
| Antigravity     | Kit        |  31.98 | 130.24 |    143.90 |       1 |  210 |
| OpenCode ACP    | Existing   |  17.57 |  17.42 |     22.95 |       4 | 1971 |
| OpenCode ACP    | Kit        |  18.84 | 407.64 |    413.99 |       1 |  495 |
| Antigravity ACP | Existing   |  14.07 |  13.21 |     15.19 |       4 |  782 |
| Antigravity ACP | Kit        |  13.69 | 106.19 |    108.45 |       1 |  195 |

Capping Gemini at one idle worker saved 822 MiB across four chats. Waking an older chat took 465 ms, up from 3.7 ms with all four workers resident. For a user switching between active chats, leave room for the working set.

### Worker failure

All 15 [worker-loss checks](./README.md#worker-loss) passed through the server. Each used two isolated workers with real CLIs. The unaffected chat retained its worker and completed its next prompt in every check.

| Point of failure                       | Checks | Observed behavior                                                                |
| -------------------------------------- | -----: | -------------------------------------------------------------------------------- |
| Between turns                          |      7 | The next prompt resumed the saved ID and history once.                           |
| During a turn, except Claude Code      |      6 | The original turn ended once with a visible failure. No prompt was resent.       |
| Claude Code after the input was saved  |      1 | The SDK verified the input ID. A single continuation finished the original turn. |
| Claude Code before the input was saved |      1 | The turn failed once. There was no continuation.                                 |

The peer check covers separate processes. Chats sharing one process can fail together. Transcript verification also cannot guarantee that an interrupted external tool had no side effects.

## Validation

The main report includes 2,640 completed trials, 35,610 user prompts, 5,400 tool calls, 216 tool lookups and 3,270 title requests. Of these, 2,100 trials ran directly and 540 ran through the development server. The SDK recorded 18,816 prompt dispatches and 3,168 native resumes on the managed paths. Controls had no session-manager activity. The separate OpenCode check added 90 trials and 1,080 prompts.

The report checks conversation history, worker counts, starts, closes, tool routing and terminal events. Warm-ups and failure probes are excluded. A separate calculation checked 1,732 medians and p95 values and 400 paired changes with their confidence intervals against the raw trials.

An initial Codex server block hit the benchmark’s three-second wait for an asynchronous chat title. The incomplete block was discarded and all Codex server comparisons were rerun with a 30-second post-trial wait. Title verification is outside the timing window and requires the exact request count.

These model names identify the replay configuration. The Codex MCP trial uses `gpt-5.5`.

| Agent           | CLI                   | Replay model             |
| --------------- | --------------------- | ------------------------ |
| Codex           | codex-cli 0.178.0     | `gpt-6.3-astra`          |
| Claude Code     | 2.1.351 (Claude Code) | `claude-sonnet-4-6`      |
| Gemini CLI      | 0.74.0                | `gemini-2.5-flash`       |
| OpenCode        | opencode v2.6.1       | `bench`                  |
| Antigravity     | 1.5.32                | `gemini-3.1-pro-preview` |
| OpenCode ACP    | opencode v2.6.1       | `bench`                  |
| Antigravity ACP | 1.5.32                | `gemini-3.1-pro-preview` |
