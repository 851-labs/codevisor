# Crash and error reports

Owned by client-errors. The switch is **Settings → General → Send crash and error reports**. Analytics has its own switch.

## Consent

Swift reads `shareCrashReports` before starting Sentry. It checks again before sending, closes the SDK on opt-out and removes its Diagnostics cache. See `AppRuntime.swift`, `DiagnosticsClient.swift` and `DiagnosticsPrivacyFilter.swift`. The setting follows the account. In Blood it belongs to the settings object in client.sqlite and the synced settings list.

A missing or unreadable store must leave the reporter off. The default value displayed while loading cannot grant consent. A local opt-out must stop recording immediately, cancel pending sends and purge the file even when the save fails. A synced opt-out has the same effect. The profile worker reads the Swift boolean from the settings row before reporting is eligible. A missing field stays off. Saving patches that one field and preserves unrelated choices. `Preferences.may_report()` requires a confirmed on value. A failed save keeps the gate closed. Account sync and production transport still need integration.

## What can travel

- Use fixed action names and failure types. Never pass a message, key press, URL, log line, request, thread name, file, memory dump, user or machine identifier to the reporter. Swift also disables automatic breadcrumbs, tracing, network capture, logging and default personal information.
- Keep at most eight actions and 64 frames, innermost first locally. Resolve frame numbers against the matching binary and reverse them for Sentry. Never trust symbols supplied by the pending file. Discard unknown builds.
- The appcast writer takes version, build and channel. Use the short version in the client release, the decimal build in dist and alpha or stable in update_channel. Keep the system version numeric and the graphics vendor from a fixed list. Never send the raw driver description.
- Only a distributed release may use production. The trial transport can connect only to loopback. Samples, tests and development runs must never open production transport.

## Checking it

Run `./b test apps/client/errors/live apps/client/profile --live`. The socket test uses a made-up build, a temporary pending file and a local listener. A failed send leaves the file for the next launch. Success removes it. Opt-out removes it without contacting the listener.

The server builds its release as `codevisor-server@<version>` in `apps/server-blood/telemetry/events.blood`. Its trap reader takes the function and source location from the log. The client must never forward those log lines, even for a trap.

Before enabling production, check a real trap, native fault and blocked window in each distributed binary against a scratch collector. Check the crash build across an update and inspect the received frames, breadcrumbs and metadata. The first production event is a separate manual check by the release owner.

## Windows rollback and the last process exit

Use a shared file format. The Windows launcher, Blood server and client have separate build roots. A reader in one should not have to link another. The process that observes termination owns the write. Keep one `last-exit.json` in the private diagnostics directory of the process being watched, separate from both the pending report and the server log.

A version 1 example for a Windows access violation follows.

```json
{
  "schemaVersion": 1,
  "build": 42,
  "pid": 1234,
  "exitedAtMs": 1700000000000,
  "exitCode": 3221225477
}
```

All fields are required JSON integers. Use the positive build number of the process that exited, taken from its manifest at launch. The PID is a positive unsigned 32-bit process ID. The time is UTC Unix milliseconds. Build and time must fit exactly in a JavaScript safe integer. The exit code is a Windows DWORD from 0 through 4294967295. For example, signed -1073741819 has the bit pattern 0xC0000005 and is stored as 3221225477.

- Observe the process handle becoming signaled before reading its exit code. Even 259 can be a final exit code. Missing status means unknown. Never turn it into zero.
- Write just those five fields to a sibling temporary file and replace the old record atomically. No paths, arguments, output, account or machine names. Honor disabled reporting by purging the file and skipping new writes.
- On rollback, match the failed launch's build and PID and require the exit time to fall between launch and observation. Ignore missing, malformed, stale or newer-schema records. This prevents a reused PID or a different build from being blamed.
- Keep this record local. Never attach it or copy PID or exact time to Sentry. A startup error or an existing Blood trap with frames takes precedence. An exit alone cannot identify a faulting function and should never produce a second crash event.

## Trial recorder

The live adapter provides `client.errors.Reports`. Use `note` for named actions and `report` for an unexpected handled failure. Samples provide a silent layer. Native handlers reserve a single private pending file. The first fault wins until the next start. Use `disable` to disarm and remove even a completed record. Normal shutdown discards an empty reservation and leaves a completed report for the next launch.

Build with `--symbols` for the Linux trial. Replay reads function names from the running executable for the build that crashed. It filters out its own frames and strips compiler suffixes. The Linux trap observer watches the runtime's diagnostic stream in memory because a Blood trap exits directly with status 101. Only offsets within the executable enter the record. A five-second one-shot timer samples the window thread while it is marked busy. Leave it disarmed during waits for input.

The adapter is not yet enabled in distributed builds. The Linux trials used temporary startup hooks, a synthetic build and a loopback listener. They covered a handled failure, a Blood assertion, a native abort and a deliberate stall. A release must supply verified consent, the actual release metadata, symbols that survive an upgrade and a transport outside the window thread. The trial receiver does not establish that a real Sentry project accepts the event.

A scratch server test using a fixture trap produced the expected server version and a readable caller and faulting function. The server sends a source filename and line, omits dist and defaults to stable without a synced channel. Do not copy its frame fields into client reports.

## Local packaged trial

Use an isolated test profile and a scratch server. Build with `BLOOD_FLAGS=--symbols ./b package --version 1.2.3`. Extract the package and launch the packaged executable with `--server-data`, `--cache` and an explicit `--client-data` directory. Only a launch with that last argument reads `CODEVISOR_REPORT_TRIAL`. An example value for a loopback listener on port 38917 follows.

```json
{
  "port": 38917,
  "build": {
    "number": 456,
    "version": "1.2.3",
    "channel": "alpha",
    "system": "Linux",
    "revision": "6.8",
    "graphics": "Software"
  }
}
```

All metadata here is synthetic. The trial does not discover release information or contact a production project. It posts an envelope to the local listener at `/api/1/envelope/`. Start with a saved true switch in the scratch profile. After a fault check that `trial-report` contains only numbers under the expected keys. Restart the same binary and verify that the listener sees readable functions. Repeat with the switch saved false and verify that the record disappears without a request.

The profile update opens the gate. A worker resolves symbols and retries the previous report before the window arms capture. The window times drawing, input and turns separately so its ordinary idle wait does not count as a hang. Turning the switch off removes the record. Replay checks that the same record is still present before posting. A request that already left the process cannot be recalled.

Optimized Linux x86-64 packages can omit frame pointers. The native recorder resolves the local signal-context functions from libunwind.so.8 before arming. Without that library it falls back to frame pointers, which can yield an empty trace. The Debian package trial used the library. Keep symbols in the executable used for replay.
