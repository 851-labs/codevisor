# Plugin panes, inline apps and live previews

## Show tools beside a conversation

- New Tab includes available plugin offers. Resolve machine, plugin and pane. Request a temporary launch URL. Show loading, missing plugin information, malformed address, uninstall, failed load and Retry. Keep the allowed origin for main-frame navigation. Open eligible outside HTTP(S) or mail links externally. Cancel unsupported navigation.
- A tool can deliver an inline app in a chat. Show inline, beside chat, in its own tab or picture in picture. Preserve view identity when moving. Show Here reclaims the view. Distinguish app-requested close, hidden or closed tab, moved app, expired link, uninstalled plugin and load failure. Reopen only when the backing view still exists.
- Agent live previews include computer and browser activity. Drag or resize, pin to any corner, Reset Size, Refresh, Show in Chat, Open in Tab, Open Full Screen or Close where supported. Keep inactive overlays from stealing input. Treat a stale/offline preview as a picture. No dedicated default key. Use pane commands when docked.

## State and service

Workspace descriptors retain plugin and resource IDs. Transcript carries inline references. Server owns app context and revision. Reacquire tokens on restore. Live surfaces and connection progress are transient. POST `/v1/plugins/{plugin}/panes/{pane}/token` or `/v1/plugins/apps/{view}/token`. Use returned web origin, app messages, `session.output`, `navigation.changed` and `/v1/live-preview/socket` for supported previews.

**Reconsider** A blank web view hides the difference between movement, expiration and deletion. Keep a single visible owner and a recovery action at the old location.

## Parity check

Move an app from transcript to a split and back. Reconcile close and visibility messages with the current owner. Reject late content from a discarded view and route external links outside its allowed origin.

Related Swift tests include [PluginAppDisplayMode](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/PluginAppDisplayModeTests.swift), [PluginAppInlineModelCache](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/PluginAppInlineModelCacheTests.swift), [WebPaneNavigation](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/WebPaneNavigationTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Panes` — [PluginPaneFactory.swift](../../../apps/macos/Codevisor/Features/Panes/PluginPaneFactory.swift), [PluginPane.swift](../../../apps/macos/Codevisor/Features/Panes/PluginPane.swift), [PluginAppPane.swift](../../../apps/macos/Codevisor/Features/Panes/PluginAppPane.swift), [PluginAppPaneHost.swift](../../../apps/macos/Codevisor/Features/Panes/PluginAppPaneHost.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/PluginApps` — [PluginAppPaneModel.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/PluginApps/PluginAppPaneModel.swift), [PluginAppInlineModel.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/PluginApps/PluginAppInlineModel.swift), [PluginAppInlineContent.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/PluginApps/PluginAppInlineContent.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI` — [WebPaneNavigation.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/WebPaneNavigation.swift), [WebPaneView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/WebPaneView.swift), [WebConnectionRecovery.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/WebConnectionRecovery.swift)
- `apps/macos/Codevisor/Features/Session/ComputerUse` — [ComputerUsePiPOverlay.swift](../../../apps/macos/Codevisor/Features/Session/ComputerUse/ComputerUsePiPOverlay.swift), [BrowserUsePiPModel.swift](../../../apps/macos/Codevisor/Features/Session/ComputerUse/BrowserUsePiPModel.swift), [ComputerUsePiPModel.swift](../../../apps/macos/Codevisor/Features/Session/ComputerUse/ComputerUsePiPModel.swift), [PluginAppPiPCard.swift](../../../apps/macos/Codevisor/Features/Session/ComputerUse/PluginAppPiPCard.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Plugins.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Plugins.swift), [CodevisorServerClient+PluginApps.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+PluginApps.swift)

[All areas](README.md)

## Left

- [ ] (L) Choose a plugin in New Tab and open its page on the right machine, including after restarting the app. waits for client-files
- [ ] (L) Use an app returned by a tool inside chat and see it update while the agent works. waits for client-files and client-transcript
- [ ] (M) Move the same app beside chat, into a tab or picture in picture and bring it back with Show Here without losing its state. waits for client-files
- [ ] (M) Follow links inside the page and open outside web or mail links in the right app, with unsupported destinations blocked. waits for client-files
- [ ] (L) Watch live computer or browser activity, refresh it and keep a still picture when the machine goes offline.
- [ ] (M) Drag, resize, pin or reset a preview, move it between chat, a tab and full screen, and close it without losing typing focus.
- [ ] (M) See whether an app moved, was hidden or closed, expired or was uninstalled and reopen it only when available.
- [ ] (M) Retry failed loads and recover from missing plugin details or invalid addresses without old updates replacing the current view.
