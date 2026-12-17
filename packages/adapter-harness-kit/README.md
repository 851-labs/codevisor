# Harness Kit in Codevisor

This experiment keeps Codevisor's existing chat IDs, saved transcripts, account selection, permissions and controls. Enable it in the development runner and open a normal Codex, Claude Code or ACP chat. Existing chats can be opened with the experiment on or off. Prompts in the app use the account selected in Codevisor and can incur charges.

```sh
CODEVISOR_HARNESS_KIT=1 bun run dev
```

For multiple Codex chats in the same workspace, try sharing one app-server. The last option adds explicit ACP entries for OpenCode and Antigravity.

```sh
CODEVISOR_HARNESS_KIT=1,codex-shared,acp-agents bun run dev
```

Restart the dev instance to change settings. Leave the variable unset to use the existing transports.

| Value          | Effect                                                                                              |
| -------------- | --------------------------------------------------------------------------------------------------- |
| `1`            | Enable all three transports with one worker per chat.                                               |
| `codex`        | Use Kit for Codex RPC with a dedicated worker.                                                      |
| `codex-shared` | Enable Kit's Codex RPC and share compatible workers.                                                |
| `claude`       | Let Kit manage the Claude Code process.                                                             |
| `acp`          | Use Kit for ACP framing and initialization, including Cursor, Grok Build and legacy OpenCode paths. |
| `acp-agents`   | Add OpenCode (ACP) and Antigravity (ACP) to the picker. Combine with `acp` or `1` to use Kit.       |
| `prototype`    | Use this value alone to reopen the earlier read-only `codex-kit` experiment.                        |

## What to try

1. Send a prompt, switch away mid-reply and reconnect. The same assistant item should continue streaming. Send a follow-up after restarting the runner.
2. In Codex, try a fork, a workspace skill, attachments, approval prompts, steering, goals and a tool call. Open two chats in one workspace and check that an approval or interruption affects only the intended chat.
3. In Claude Code, try a tool, a mode change and a queued message. Check that a completed chat can resume after its worker exits.
4. Select Gemini CLI or one of the explicit ACP entries. Try a model option, a permission decision and cancellation. The CLI determines which capabilities it offers. Antigravity uses `gemini-api-key` when a key is configured and the agent advertises that method.

## Ownership and limits

Codevisor already owns the conversation lifecycle and event stream. This integration uses Kit's native transport functions directly. It does not add a second session manager. Codevisor still handles the tool gateway, transcript storage, auth refresh, titles, process-tree cleanup for Codex and each agent's event translation.

- Codex uses `createCodexClient` with the existing stdio transport and initialization sequence. A shared worker requires a matching account, principal, executable, working directory, feature flags and launch environment, including gateway credentials. Per-chat account hooks keep their own worker. The scope is hashed in memory.
- With `codex-shared`, each lease owns its thread, title and child activity. Closing a chat releases its threads. The final lease closes the worker. A worker crash affects every lease sharing it. The next explicit prompt resumes the saved thread. Codevisor never resubmits a failed prompt. A dedicated worker or the final chat on a shared worker can pause a running turn for native restart recovery. With other chats still attached, Codevisor interrupts only the requesting turn. Use dedicated workers if every chat needs independent restart recovery.
- Claude Code uses the same version of the official Agent SDK in both modes. Kit wraps the SDK's process launcher and awaits shutdown. Hooks, queued-message cancellation, tool decisions and session IDs stay with the existing adapter.
- ACP uses `acpStream` and `initializeAcp` with Codevisor's typed client, tools and extension handlers. The normal OpenCode v2 HTTP and Antigravity providers are unchanged. The ACP entries have separate histories and capabilities. Cancellation ends the original prompt once. An unresponsive ACP worker is retired after a 1.5 second grace period.

## Parity checks

The production provider keeps translating native events and handling controls in both modes. Each test runs the same actions on the existing transport and on Kit. The Codex tests also run with sharing enabled.

| Agent                                                       | What the tests compare                                                                                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| [Codex](../runner/src/codex-parity.test.ts)                 | Session configuration, images and skills, steering, goals, forking, simultaneous approval decisions, worker loss, restart and interruption |
| [Claude Code](../runner/src/agent-transport-parity.test.ts) | SDK launch, permission mode, hooks, a denied tool, withdrawing a queued message and reopening the original conversation in a new process   |
| [ACP](../runner/src/agent-transport-parity.test.ts)         | Authentication, model selection, HTTP tools, approvals, loading a saved chat, cancellation and a worker exiting mid-turn                   |

The [worker scope tests](./src/native.test.ts) check account and credential isolation. The [ACP turn tests](../adapter-acp/src/turns.test.ts) cover cancellation during account setup, unresponsive agents and losing a process during cancellation.

A failed Codex or ACP worker ends a streaming turn once with its original turn ID. The next message can reopen the saved conversation if the agent supports loading it. Claude Code retains its existing continuation behavior after a process exits mid-turn. A continuation can repeat work that was in progress, so check tool side effects after a crash.

## Dependencies and measurements

The lockfile pins `@lil-tech/harness-kit@0.8.0`. The experimental native exports live in the [SDK commit 6569003](https://github.com/851-labs/lil-harness-kit/tree/65690039d2a941c01ed46506f15b00051163cac2). Bun applies a checked-in patch to the package's JavaScript and declarations so a clean checkout can run without a sibling repo. Remove the patch when upgrading to a published version with those exports.

See the [measurements](../runner/bench/results.md) and [benchmark guide](../runner/bench/README.md) for the results, commands and limits of the comparison.
