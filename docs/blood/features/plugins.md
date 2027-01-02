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

Browse Plugins filters cards as you type in the toolbar, including publisher and description. Clear Search restores the full catalog without another request. Escape clears the field first and Back returns to Plugins. The name and the Add or Open button both take you to the same place. Each button includes the plugin name for screen readers. Right-click a card for Website when the publisher supplies a public HTTPS link. Icons come from the machine, with the first letter as a fallback. If loading fails, Try Again stays in the catalog.

The machine picker scopes the list and tool inspection. Opening a server shows all machines together. As in Swift, the list matches servers by name. Each machine supplies its own server ID and effective state, including the local override. A refused switch restores the previous value. Tools are read-only, as in Swift. The local OAuth handoff uses the server’s browser ticket. The settings page stays available for checking, cancelling or retrying when a browser window goes away without a callback.

A potential extension beyond Swift would allow individual tools to be disabled. That requires enforcement at the gateway and an explicit policy for how a project or session inherits the setting.

Add MCP opens a sheet. HTTP and STDIO share the Name field. STDIO keeps the command separate from its arguments so quoted arguments do not need another layer of shell quoting. Advanced OAuth, HTTP headers and environment variables expand on demand. Only public values and the names of filled secure controls determine when Add becomes available.

The custom server editor applies connection changes together on Save. Swift commits individual fields on blur, which can reconnect a server before the rest of a change is ready. Blood sends only changed fields and shows the names of saved headers and environment variables. Clearing a switch queues a removal until Save. Cancel discards it.

Account guides keep typed credentials in masked controls across steps. The form validates by field name alone. A single submission empties the controls and combines their values with the public answers in the service. A refusal returns to the field the server identified. Only a known field label can appear in the error because a provider message could repeat the input. Retrying requires fresh credentials. Leaving the page discards unsent credentials.

Custom MCP servers use the same masked controls for bearer tokens, OAuth client secrets, HTTP headers and environment variables. After a pause in typing, Automatic checks the current address without sending those values. It suggests a name and shows the detected authorization. Editing either choice takes precedence over the suggestion. A reply for a previous address is ignored. HTTP header names are compared without regard to case, while local environment variables preserve case. Removing an entry or switching transports discards the corresponding unsent values.

While Plugins is open, the client checks for completion every two seconds for the current browser attempt. Cancel and retry interrupt a pending check. Late replies cannot complete a different attempt.

After sign-in starts from a form, Review and Try Again returns to the public answers with the credentials cleared. Both servers change a public revision on successful OAuth sign-in, even when the account name, identity and creation date stay the same. A different identity is refused in the browser. The client keeps the previous account and offers retry, including after the 15-minute timeout.

The account install sheet pairs the app and service icons above the title and description. Close cancels, the full-width action adds the account and the terms link opens in the browser. As in Swift, Website is in the catalog card menu.

Every plugin of the catalog has this sheet. It asks for what the plugin has to know under Configuration, checks whether it takes a sign-in and offers “Use Without Signing In” where that works. Close leads back to the same search. The age and publisher limits of the Swift app count only on iOS, so there are none here.

Adding a plugin also records for the account that the person agreed to it. `client.cloud.outbox` keeps that in `client.sqlite` under the Swift app’s name until the cloud has it, and sends it after the next sign-in or refresh. Someone without an account can agree too. A server of one’s own is known by its host or program only. A command with arguments isn’t sent at all, since they could hold a secret and the cloud refuses them anyway.

Before install, Capabilities lists nonempty Tools, Skills, Events and Panes in that order. Each count opens a read-only list from the same catalog entry. Back or Escape returns to the review without installing. Tool effects stay visible where the server supplies them, so you can see what a tool can change.

### Guided accounts

The setup sheet shows every numbered step in order. The current step expands with its fields and receives keyboard focus. Return advances the guide. Back and completed steps let you revisit earlier answers. Required fields enable Continue and the final Connect action. Optional fields can stay empty at any step. A generated secret shows where it comes from, never its value. After a refusal the guide returns to the named field, keeps public answers and asks for cleared credentials again.

On Linux a scratch provider exercised a three-step guide with required, optional and generated fields. It rejected an earlier key on the final call, accepted a retry and returned a connected account.

## In an answer

A plugin request stays on the turn that asked for it. Connect opens the existing plugin review or account page for that workspace. Swift presents its sheets over the answer. Reusing Settings gives the connection one place to return to after switching chats or leaving the browser. The server reports Connected and notifies the agent. A setup request does not require a question response and survives the end of the turn.

Reinstalling a plugin can restore a local off switch. Read it before offering account setup so the server can check the account. The user chooses when to enable the plugin.

## Between machines

Machines don’t ask each other what a person set up. The client carries it, as the Swift app does: `client.fleet_sync` merges the lists of `/v1/sync` between the machines that answer, and the later change wins. It keeps them in `client.sqlite` under the names that the Swift app uses, so a change also reaches a machine that comes back after the first one is gone. It follows `sync.changed` and asks nothing on a timer. A sandbox only hears which harnesses there are. On two scratch servers a plugin and a skill with its file were on the other one two seconds after they were added, and gone two seconds after their removal. The same happened when the other machine was away meanwhile.

Each machine of a built-in tool says what it lacks, such as the packages to install for Computer Use on Ubuntu. For any other server it only says “Unavailable”, since its error could repeat what somebody typed.

The page of an installed plugin counts its tools, skills, events, panes and its own automations. Each opens a list. An automation names its chat and why it is paused. Accounts show only for plugins that have them.

A machine elsewhere signs in through a browser here only if the cloud takes the callback, so that machine has to belong to the account. If it doesn’t, the app says so at once. If the provider refuses the cloud’s callback, this computer signs in with its own copy of the plugin, and the account carries the sign-in to the other machines. An interrupted start is never repeated by itself, since it may have begun.

The question before an account goes names the account and how many automations need it. An account from a browser signs out, one with keys is removed.

## Left

- [x] Review configuration and restrictions during installation and inspect skills, events and panes from a live plugin.
- [x] See saved credential hints and the same compact account fields as on Mac.
- [x] See the other machines’ switches catch up after a disconnect or a refused change.
- [ ] (M) See what blocks Computer Use and finish the Browser Use extension setup on a supported machine. What blocks it shows on Linux. The permissions of a Mac and the extension need a real Mac and Chrome.
- [x] Sign in on this computer when a plugin card was sent from another machine and see how to recover if that machine disconnects.
- [x] Inspect automations and webhook addresses, see when there are none and confirm removal of a subscription.
- [x] Sign out, reconnect or remove an account with active subscriptions and see what to do if removal is refused.
- [x] Confirm global removal and see the plugin disappear on every machine.
- [x] Retry recording outstanding consent after an interruption without repeating setup.
