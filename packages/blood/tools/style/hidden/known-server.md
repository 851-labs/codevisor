# Known server state machines

[known.txt](known.txt) is the checker baseline. Remove entries as each machine is fixed. `./b style --lives` lists what else to look at.

The server has no entries in the baseline any more, and `./b style` takes every sign there for a find, also those that only a person can judge.

## Additional cases to review outside the baseline

- Upstream sign-in retries can remain marked running after worker launch refusal. Check cancellation, stale retries and replacement sessions. Preserve existing `mcp_servers.connection_state`, `tool_count` and `detail` values when typing connection states.
- Check relay gateway delivery failures, acceptance, probe tracking and recovery deadlines in `relay/gateway_call.blood`.
- Check process time limits, terminal descriptor and waiter fallbacks, and application startup and shutdown stages.
- Check managed restart bindings and event cursors, harness status in syncing, Muse agent rows, OpenCode sign-in scheduling, upstream stream deadlines and vault coordination.
- Audit the remaining folders for combinations the checker cannot see. An empty baseline alone does not establish completion.
