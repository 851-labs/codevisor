# Plugin catalog, accounts, MCP and events

## Discover and configure

- Settings → Plugins groups built-ins and installed tools. Add Plugin offers Browse Plugins or Add MCP. Search catalog, handle loading, empty, no match, retry and removed item. Inspect description, publisher, website, permissions, capabilities and counts. Open tool, skill, event, pane and automation lists. Expose webhook URL when provided. Connect, Install or Use Without Signing In when allowed.
- Show per-machine status and enablement, blocked/unavailable and offline entries. Built-in Computer Use requires Accessibility and Screen Recording. Browser Use offers Chrome extension setup. For missing details offer Back to Plugins. Confirm global removal across machines.
- Connect from catalog, account section or a chat request. Walk through sign-in or ordered setup guide, show current and earlier steps, required, optional, generated and secret fields, account label, checking, waiting on browser, cancellation, error and retry. Add, edit, sign in again, sign out or remove. Respect server refusals and dependent subscriptions. Show automations including empty state and confirmed removal.
- Add MCP supports HTTP URL or local command/arguments. Detect auth automatically or choose OAuth, bearer token or none. Advanced scopes and optional client ID/secret, HTTP headers or environment variables. Require unique nonblank names and values for new rows. Distinguish keep saved value, replace and remove. Show connecting, tool list, unavailable and sign-in-required states. No dedicated global key.

## Persistence and service

Sync server definitions, per-machine overrides, plugin accounts, credentials and event subscriptions separately. Temporary OAuth handoff and unfinished forms expire. Machine changes, `mcp.updated`, `plugin.subscriptions.updated`, `sync.changed` and `server.features.updated` drive refresh.

Under `/v1` use `/plugins/catalog` and `/{id}` with install/sign-in, `/sign-in/{id}`, `/plugins/{id}/accounts` and account ID, `/oauth/start` on accounts, `/plugins/oauth/complete`, `/plugins/events/subscriptions` with session filter or deletion by ID. `/mcps` GET/POST, `/mcps/{id}` PATCH/DELETE, `/mcps/detect-auth`, per-server `/oauth-start`, `/oauth-disconnect`, `/tools`. `/browser-use` and extension actions, `/sync/mcps/reconcile`. Plugin panes acquire separate tokens.

**Reconsider** An account can be configured while a particular machine still lacks access. Keep installation, authentication and subscription status distinct.

## Parity check

Start setup from a remote card. Handle sign-in on the local machine, missing local machine, rejected cross-device setup and interruption. Close on successful connection or new account. Preserve outstanding consent for retry when the service cannot record it.

Related Swift tests include [PluginSetupModel](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/PluginSetupModelTests.swift), [PluginAccountGuideModel](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/PluginAccountGuideModelTests.swift), [PluginConsentOutbox](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/PluginConsentOutboxTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Settings` — [McpSettingsView.swift](../../../apps/macos/Codevisor/Features/Settings/McpSettingsView.swift), [McpPluginListPage.swift](../../../apps/macos/Codevisor/Features/Settings/McpPluginListPage.swift), [McpPluginDetailForm.swift](../../../apps/macos/Codevisor/Features/Settings/McpPluginDetailForm.swift), [PluginSettingsModel.swift](../../../apps/macos/Codevisor/Features/Settings/PluginSettingsModel.swift)
- `apps/macos/Codevisor/Features/Settings/Views` — [PluginCatalogPage.swift](../../../apps/macos/Codevisor/Features/Settings/Views/PluginCatalogPage.swift), [PluginCatalogInstallSheet.swift](../../../apps/macos/Codevisor/Features/Settings/Views/PluginCatalogInstallSheet.swift), [PluginAccountEditorSheet.swift](../../../apps/macos/Codevisor/Features/Settings/Views/PluginAccountEditorSheet.swift), [PluginAutomationsPage.swift](../../../apps/macos/Codevisor/Features/Settings/Views/PluginAutomationsPage.swift), [McpServerEditorSheet.swift](../../../apps/macos/Codevisor/Features/Settings/Views/McpServerEditorSheet.swift), [McpKeyValueEditor.swift](../../../apps/macos/Codevisor/Features/Settings/Views/McpKeyValueEditor.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI` — [PluginConnectSheet.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/PluginConnectSheet.swift), [PluginAccountGuideModel.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/PluginAccountGuideModel.swift), [PluginAccountsModel.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/PluginAccountsModel.swift), [McpGlobalModel.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/McpGlobalModel.swift), [PluginSubscriptionsModel.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/PluginSubscriptionsModel.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Services` — [McpFleet.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/McpFleet.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Mcps.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Mcps.swift), [CodevisorServerClient+Plugins.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Plugins.swift), [CodevisorServerClient+PluginAccounts.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+PluginAccounts.swift)

- Additional sources — [PluginConsentOutbox.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/PluginConsentOutbox.swift), [PluginConnectModel.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/PluginConnectModel.swift)

[All areas](README.md)

## Blood settings

The machine picker scopes the list and tool inspection. Opening a server shows all machines together. As in Swift, the list matches servers by name. Each machine supplies its own server ID and effective state, including the local override. A refused switch restores the previous value. Tools are read-only, as in Swift. The local OAuth handoff uses the server’s browser ticket. The settings page stays available for checking, cancelling or retrying when a browser window goes away without a callback.

A potential extension beyond Swift would allow individual tools to be disabled. That requires enforcement at the gateway and an explicit policy for how a project or session inherits the setting.

The custom server editor applies connection changes together on Save. Swift commits individual fields on blur, which can reconnect a server before the rest of a change is ready. Blood sends only changed fields and shows the names of saved headers and environment variables. Clearing a switch queues a removal until Save. Cancel discards it.

Account guides keep typed credentials in masked controls across steps. The form validates by field name alone. A single submission empties the controls and combines their values with the public answers in the service. A refusal returns to the field the server identified. Only a known field label can appear in the error because a provider message could repeat the input. Retrying requires fresh credentials. Leaving the page discards unsent credentials.

Custom MCP servers use the same masked controls for bearer tokens, OAuth client secrets, HTTP headers and environment variables. Automatic detection runs before submission and never receives those values. HTTP header names are compared without regard to case, while local environment variables preserve case. Removing an entry or switching transports discards the corresponding unsent values.

After sign-in starts from a form, Review and Try Again returns to the public answers with the credentials cleared. An unchanged account that was already signed in cannot confirm a new attempt. The current account list cannot distinguish a credential-only refresh from an unfinished sign-in when all public fields stay the same. A future server response could acknowledge completion by attempt ID.

## Left

- [ ] (M) See built-in tools and installed plugins in their own groups, with connection and availability across machines at a glance.
- [ ] (M) Browse and search the catalog in cards, open installed plugins and recover from an empty search, a missing plugin or a failed load.
- [ ] (M) Review the publisher, website, permissions, configuration and expandable tool, skill, event and pane counts before installing.
- [ ] (S) Add and edit several accounts in sheets with the same field layout, saved credential hints and actions as on Mac.
- [ ] (M) Complete a guided connection with required, optional and generated fields, revisit earlier steps and retry a rejected credential.
- [ ] (L) Sign in from the catalog or an account in the local browser, return to the app and recover after closing it, waiting too long or choosing the wrong identity.
- [ ] (M) Switch a server on or off for each machine and inspect its tools, including when another machine is offline or refuses the change.
- [ ] (M) Add an HTTP or command-line MCP server in a sheet with arguments, auth detection, optional sign-in and a connected or unavailable tool list.
- [ ] (M) Change OAuth scopes and client details, bearer tokens, headers or environment variables and keep, replace or remove saved values.
- [ ] (M) See what blocks Computer Use and finish the Browser Use extension setup on a supported machine.
- [ ] (M) Start setup from a chat card, sign in on this computer and recover when it cannot complete a request from another computer. waits for client-composer
- [ ] (M) Inspect automations and webhook addresses, see when there are none and confirm removal of a subscription.
- [ ] (M) Sign out, reconnect or remove an account with active subscriptions and see what to do if removal is refused.
- [ ] (S) Confirm global removal and see the plugin disappear on every machine.
- [ ] (M) Retry recording outstanding consent after an interruption without repeating setup.
