# Harness Kit in Codevisor

Enable the experiment in a development runner. Existing chats keep their IDs, transcripts and account selection across restarts. Normal prompts use the selected account and can incur charges.

```sh
CODEVISOR_HARNESS_KIT=1 bun run dev
```

To share compatible Codex workers and show the two additional ACP choices, run the following command instead.

```sh
CODEVISOR_HARNESS_KIT=1,codex-shared,acp-agents bun run dev
```

Restart the runner to change the setting. Leave it unset to use the existing Codevisor implementation.

| Value          | Effect                                                                                                                            |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `1`            | Manage Codex, Claude Code, Gemini CLI, OpenCode and Antigravity through Kit.                                                      |
| `codex`        | Manage Codex with a dedicated app-server per chat.                                                                                |
| `codex-shared` | Manage Codex with shared app-servers for compatible chats.                                                                        |
| `claude`       | Manage Claude Code with one SDK query per chat.                                                                                   |
| `acp`          | Manage Gemini, OpenCode and Antigravity, including their enabled ACP entries. Cursor and Grok Build use Kit's ACP transport only. |
| `acp-agents`   | Expose OpenCode (ACP) and Antigravity (ACP). Combine with `acp` or `1` to enable Kit for these entries.                           |
| `prototype`    | Use alone to reopen the earlier read-only `codex-kit` experiment.                                                                 |

## Who owns a chat?

Codevisor stores the transcript, account and native conversation ID. It authenticates the user, translates protocol events and exposes the tools and controls available in each agent. A client can reload historical events from the server's cursor.

[The runner](../runner/src/providers.ts) registers protocol drivers with [one Kit session manager](../agent-runtime/src/managed-sessions.ts). For enabled agents Kit owns the live registry, listener changes, worker leases, turn exclusion, cancellation, recovery budget, eviction, resume and shutdown. The legacy session map and lifecycle queue serve providers outside the experiment. Managed chats never enter that map.

[The driver](../agent-runtime/src/session-driver.ts) passes structured prompts and provider controls through unchanged. Kit pins the binding while a turn or control is in progress. Approvals, goals and background work can veto eviction. A listener can reattach during a turn. Opening an evicted chat for display keeps it asleep. A subsequent prompt or control reopens the saved ID, reapplies selections and never silently starts a different chat.

- **Codex** uses Kit's RPC client. Sharing requires compatible launch settings, workspace, account, principal and environment. Chat-specific account hooks force a dedicated client. Per-thread leases route tool approvals and child activity. Pausing the only lease can retain native restart recovery. If other chats share that process, pausing interrupts just the requesting turn. A process crash interrupts all of its active turns.
- **Claude Code** keeps the official Agent SDK, hooks, queued messages and approvals. Kit owns the stream recovery budget, with waits of one and two seconds by default. After a crash Kit checks for the user message ID in the CLI's saved transcript. A verified turn can continue without resending the prompt. If the message is missing or unverifiable, the turn ends with a visible failure. Check the effects of interrupted tools before requesting a retry.
- **Gemini CLI and ACP entries** use Kit's stream and initialization helpers. Codevisor retains the typed handlers for tools, authentication and protocol extensions. Resumption depends on the capabilities advertised by the CLI. An unresponsive worker can be retired after cancellation.
- **OpenCode** uses the native v2 HTTP provider and Kit's server pool. A matching launch environment and tool endpoint can share a server. The last lease stops it. Older OpenCode clients still use the ACP fallback.
- **Antigravity** keeps its native streaming protocol, models and reasoning levels. Restoring the selected variant at launch avoids starting a second process. Its ACP entry uses a separate history and negotiates the CLI's available methods.

Kit's default idle budget is 32 Codex sessions without a timer and four sessions per other agent with a 60-second timeout. These limits apply to idle, resumable sessions. A new chat may need its first successful turn before the CLI has a saved history. A crashed turn ends once. Kit can resume saved history on the next explicit input without automatically retrying a failed action.

## Check the integration

1. Switch away from a streaming chat, then reconnect. Check that the same assistant message continues. Restart the runner, reopen the same chat and ask a follow-up.
2. Open two Codex chats in one workspace. Try a fork, attachment, skill, goal, steering request and approval. Interrupt one chat while its peer is running.
3. In Claude Code, change the permission mode and withdraw a queued message. Check that a follow-up after idle eviction uses the same conversation.
4. Compare the native OpenCode and Antigravity entries with their ACP alternatives. In Gemini and the two ACP entries, try a model change, a tool decision and cancellation.

| Coverage                                                                            | Tests                                                                                                |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Forks, images, skills, goals, permissions, restart and worker loss                  | [Codex](../runner/src/codex-parity.test.ts)                                                          |
| Claude controls, ACP capabilities, auth, MCP, listener replacement and cancellation | [Claude and ACP](../runner/src/agent-transport-parity.test.ts)                                       |
| Recovery budget and continuation                                                    | [Claude Code](../adapter-claude/src/provider.test.ts)                                                |
| Model and reasoning restoration                                                     | [Antigravity](../adapter-antigravity/src/provider.test.ts)                                           |
| Five-agent eviction, credential rotation and failed restore                         | [Managed sessions](../agent-runtime/src/managed-sessions.test.ts)                                    |
| Listener changes during approvals and model restoration                             | [OpenCode controls](../adapter-opencode/src/managed-session.test.ts)                                 |
| Native server leases, account isolation and cancellation                            | [Worker scopes](./src/native.test.ts) and [OpenCode](../adapter-opencode/src/server-session.test.ts) |

## Dependencies and measurements

The lockfile pins `@lil-tech/harness-kit@0.8.0`. Bun applies a checked-in patch built from the [experimental SDK](https://github.com/851-labs/lil-harness-kit/tree/51613bac8d7f09ed15178c03165be30290752faa). No sibling checkout is needed to run the app. Remove the patch after upgrading to a release with the managed-provider API.

See the [results](../runner/bench/results.md) and [benchmark guide](../runner/bench/README.md) for comparisons against both the existing implementation and Kit's transports alone.
