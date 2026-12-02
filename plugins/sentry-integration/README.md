# Sentry integration plugin (unreleased)

`dev.codevisor/sentry-integration` is the Sentry plugin for organizations that install the
**Codevisor** integration in Sentry. It stays behind the `sentryIntegrationPlugin` developer flag
until Sentry approves the integration. The released Sentry plugin is `dev.codevisor/sentry`
(`plugins/sentry`), which only polls.

## How the two plugins split

|                    | `dev.codevisor/sentry` (polling)                                                                  | `dev.codevisor/sentry-integration`                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Sign-in            | Sign in with Sentry (provider `sentry`, the installed OAuth client)                               | The same sign-in, client and scopes                                                                  |
| Tools and skill    | Sentry's MCP tools through `mcp.sentry.dev`, the `sentry` skill                                   | The same tools; the same skill with the integration events added                                     |
| Issue events       | `issue.created`, `issue.regressed`, `issue.escalating`, `issue.assigned`, polled every 30 seconds | The same four, within seconds from organizations with the integration, and still polled for the rest |
| Integration events | None                                                                                              | `comment.created`, `alert.fired`                                                                     |
| Webhook ingress    | None                                                                                              | `sentry`, routed by Cloud's `/hooks/push/sentry`                                                     |
| Account check      | Identity only                                                                                     | Identity, plus the account's organization ids as route keys                                          |

Everything except the webhook layer lives in `plugins/sentry` and is imported from
`@codevisor/plugin-sentry`: the Sentry API client, polling, payloads, event schemas, tool catalog,
skill text, test fakes, and the server itself. `createSentryServer(options, plugin)` takes a
`SentryPlugin` that names the server, its events and skill, any extra capabilities, how it checks an
account, and a `register` hook. This package supplies the webhook handler, the ping parser, and the
comment and alert events through that hook.

Both plugins build the four issue events with the same code, so their names, payloads and event ids
(`issue.created:<issueId>`, `issue.regressed:<activityId>`, and so on) are identical. A webhook and a
poll that report the same change produce the same event id, and the event store keeps one copy.

## Launch, once Sentry approves the integration

1. **Names.** Set this plugin's `title` to `Sentry` and `plugins/sentry`'s to `Sentry (Legacy)`.
   Point this plugin's `websiteUrl` at the docs page, and update `/docs/plugins/sentry` to describe
   it, including the integration install and the Cloud relay in "Where your data goes".
2. **Flags.** Remove `featureFlag` from this plugin's `server.json` and the `sentryIntegrationPlugin`
   flag (`apps/server/src/infra/feature-flags.ts` and Swift's `FeatureFlag`). Its
   `replaces: dev.codevisor/sentry` then hides the legacy plugin from Browse Plugins for everyone.
   Replacements are followed through chains, so `io.sentry/mcp`, which the legacy plugin replaces,
   stays hidden as well. Installed copies of the legacy plugin keep working; `replaces` only affects
   Browse.
3. **Move existing installs.** This plugin does everything the legacy one does, so moving loses
   nothing. Run it on each machine at startup, the way `retired-plugins.ts` removed the old Gmail.
   For each install of `dev.codevisor/sentry`:
   - Install `dev.codevisor/sentry-integration` if the machine doesn't have it.
   - Move each Sentry account to the new plugin. The token is valid for both plugins, so nobody signs
     in again. Then run the new plugin's account check, which stores the organization ids that
     webhooks route by.
   - Point each event subscription at the new install and account. The event name, filter,
     arguments, note and `once` flag stay as they are, and filters keep matching because the payloads
     are the same. `comment.created` and `alert.fired` subscriptions don't exist on the legacy
     plugin, so there's nothing to move for them.
   - Uninstall the legacy copy through the normal uninstall. Events it already recorded stay in that
     session's history but aren't moved.

   Sessions see no departure notice because no subscription is lost. Until this step ships,
   people who had the legacy plugin keep it as `Sentry (Legacy)` and can install the new one beside
   it.

4. **Retire the legacy plugin.** After the move has shipped in a release, delete `plugins/sentry`'s
   manifest and entry point (keep the shared code, or move it into this package), add
   `dev.codevisor/sentry` to `retiredPluginIds`, and change this plugin's `replaces` to
   `io.sentry/mcp`.

## Removing the `sentryPlugin` flag

This releases the polling plugin to everyone, independent of the launch above:

- Remove `featureFlag` from `plugins/sentry/server.json` and its expectation in
  `plugins/sentry/src/server-json.test.ts`.
- Remove `sentryPlugin` from `apps/server/src/infra/feature-flags.ts` and the Swift `FeatureFlag`
  enum, and switch the tests that use it as their example flag (the server's feature-flag, telemetry
  and analytics tests, and `FeatureFlagSyncTests`) to another flag.
- `replaces: io.sentry/mcp` then hides Sentry's own MCP server from Browse Plugins for everyone.
  Existing installs of it keep working, since each install stores its own URL. To remove it from
  the catalog entirely, delete it from `plugins/popular.json` and from the ratings in
  `apps/cloud/test/plugin-catalog.test.ts`.
- Update the Preview callout on `/docs/plugins/sentry`.
