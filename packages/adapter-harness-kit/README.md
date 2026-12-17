# Codex via Harness Kit

This experiment adds **Codex (Harness Kit)** alongside Codevisor’s regular
Codex provider. It uses [`@lil-tech/harness-kit`](https://www.npmjs.com/package/@lil-tech/harness-kit/v/0.8.0)
with the local Codex CLI in read-only mode. Prompts use your signed-in Codex
account.

## Try it

From the repository root with Codex on your PATH, run

```sh
CODEVISOR_HARNESS_KIT=1 bun run dev
```

1. Open a new chat and select **Codex (Harness Kit)** (`codex-kit`).
2. Give the chat a word to remember. Let the first turn finish.
3. Ask for a longer reply. Switch away and reopen the chat as it streams.
   The existing reply should continue, with one copy of the prompt.
4. Cancel a reply, then ask for the word. Restarting the dev instance with
   the same flag should also preserve the conversation.

Start without the flag to hide the experiment. Regular Codex remains available
for managed accounts, edits, permission prompts, automatic titles, Codevisor
tools, forks and bots.

See the [benchmarks](../runner/bench/README.md) for the comparison with
regular Codex and the instructions to reproduce the runtime measurements.

## Recovery

Codevisor owns the transcript, event replay and client connections. Harness Kit
owns Codex threads and workers. Chats can share a worker when the local account,
working directory, executable and launch environment match.

The runner stores the mapping from its session ID to the native Codex thread in
`<dataDir>/harness-kit/`. An empty chat can be opened before its first prompt.
The first prompt consumes that marker. Codex supplies a resumable thread
reference after the first successful turn.

If a worker exits mid-turn, the adapter reports the failure once. The next
explicit prompt resumes the saved thread. It never retries a submitted prompt.
If there is no valid reference, the adapter cannot recover that thread.
