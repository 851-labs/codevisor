# Known server state machines

[known.txt](known.txt) is the checker baseline. Remove entries as each machine is fixed. The following notes describe the remaining server work without adding exemptions.

## Eight baseline entries

Paths are relative to `apps/server-blood`.

| File | Machine | What to check |
|---|---|---|
| updates/checking.blood | Remembered | Publish failure and release the update slot together so a retry cannot inherit an old error. |
| upstream/site.blood | Hearing | Keep redirect bodies out of the next JSON reply. Distinguish notifications from a request with ID zero. |
| vault/credentials.blood | Refusal | Separate provider rejection, unavailable service, outage and local refusal. Preserve existing retry decisions and diagnostics. |
| vnc/displays.blood | Display | Scope X11, scaling, audio and preview data to the appropriate display kind. |
| vnc/entries.blood | rank_of | Preserve unknown display entries ahead of desktop and screen. |
| vnc/seats.blood | Seat | Keep legacy input, viewer and controller distinct. Test transfer of control and release of held input. |
| webp/prefix_codes.blood | LEAF | Distinguish leaves from branches. Preserve one-bit codes for a lone symbol and tie ordering. |
| webpages/icon_choice.blood | largest_side | Separate unknown, any and fixed sizes. A width of one million currently collides with any. |

## Additional cases to review outside the baseline

- Upstream sign-in retries can remain marked running after worker launch refusal. Check cancellation, stale retries and replacement sessions. Preserve existing `mcp_servers.connection_state`, `tool_count` and `detail` values when typing connection states.
- Check relay gateway delivery failures, acceptance, probe tracking and recovery deadlines in `relay/gateway_call.blood`.
- Check process time limits, terminal descriptor and waiter fallbacks, and application startup and shutdown stages.
- Check managed restart bindings and event cursors, harness status in syncing, Muse agent rows, OpenCode sign-in scheduling, upstream stream deadlines and vault coordination.
- Audit the remaining folders for combinations the checker cannot see. An empty baseline alone does not establish completion.
