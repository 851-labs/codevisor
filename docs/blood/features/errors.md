# Crash and error reports

Owned by client-errors. The switch is **Settings → General → Send crash and error reports**. Analytics has its own switch.

## Consent

Swift reads `shareCrashReports` before starting Sentry. It checks again before sending, closes the SDK on opt-out and removes its Diagnostics cache. See `AppRuntime.swift`, `DiagnosticsClient.swift` and `DiagnosticsPrivacyFilter.swift`. The setting follows the account. In Blood it belongs to the settings object in client.sqlite and the synced settings list.

A missing or unreadable store must leave the reporter off. The default value displayed while loading cannot grant consent. A local opt-out must stop recording immediately, cancel pending sends and purge the file even when the save fails. A synced opt-out has the same effect. The live client currently supplies `NoPreferences`, so the trial adapter stays outside normal launches.

## What can travel

- Use fixed action names and failure types. Never pass a message, key press, URL, log line, request, thread name, file, memory dump, user or machine identifier to the reporter. Swift also disables automatic breadcrumbs, tracing, network capture, logging and default personal information.
- Keep at most eight actions and 64 frames, innermost first locally. Resolve frame numbers against the matching binary and reverse them for Sentry. Never trust symbols supplied by the pending file. Discard unknown builds.
- The appcast writer takes version, build and channel. Use the short version in the client release, the decimal build in dist and alpha or stable in update_channel. Keep the system version numeric and the graphics vendor from a fixed list. Never send the raw driver description.
- Only a distributed release may use production. The trial transport can connect only to loopback. Samples, tests and development runs must never open production transport.

## Checking it

Run `./b test apps/client/errors --live`. The socket test uses a made-up build, a temporary pending file and a local listener. A failed send leaves the file for the next launch. Success removes it. Opt-out removes it without contacting the listener.

The server builds its release as `codevisor-server@<version>` in `apps/server-blood/telemetry/events.blood`. Its trap reader takes the function and source location from the log. The client must never forward those log lines, even for a trap.

Before enabling production, check a real trap, native fault and blocked window in each distributed binary against a scratch collector. Check the crash build across an update and inspect the received frames, breadcrumbs and metadata. The first production event is a separate manual check by the release owner.
