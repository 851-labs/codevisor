# Chromium browser and downloads

## Browse

- Open a browser in the workspace on the target machine. Restore its address or start at Google. Address field accepts HTTP(S) or search, suggests history and remote completions. Preserve focus while editing. Show blank/invalid, starting, first paint, loading with Stop, ready, failed with Back/Try Again and closed. Keep URL, title and favicon in the pane.
- Back, Forward, Reload, ignore cache, open link in new tab, handle popups and page dialogs including Leave/Stay for unsaved work. Open in a separate browser window and return to workspace. Handle hidden pages, frozen snapshots, memory release and reload. A retained image is not interactive.
- Open Location ⌘L, Developer Tools ⌘⌥I, Reload ⌘R, ignore cache ⌘⇧R, Zoom ⌘+ or ⌘=, ⌘−, reset ⌘0. Find on Page ⌘F, next ⌘G, previous ⌘⇧G. Browser focus takes precedence over transcript actions.
- Responsive viewport, phone 390×844, tablet 820×1180, desktop 1440×900, manual width/height 1–10000, rotate, pixel ratio 0.1–8, mobile, touch and reset. Surface resize failure. Downloads menu tracks active, complete, canceled and failed transfers. Cancel, Open, Show in Finder or Clear.
- Scope browser automation to the connected chat and its targets. Support target creation, activation, attachment and closure, permission prompts, download progress and emulated devices. Reject missing chat/target, disconnected session and attempts to close the app. Distinguish DNS, connection, proxy, secure connection, offline and redirect failures.

## State and wire

User defaults `browserHistory.{profile}` retain 200 canonical visits. Profile cookies, favicon cache, pane navigation and layout survive independently. Restore navigation without reviving dismissed dialogs. Under `/v1/browser` POST `/proxy-session`, inspect `/proxy-failure`, POST `/state/cookies`, GET/PUT `/state/panes/{pane}` and `/state/favicons/{hash}`. React to Chromium navigation, target, paint, dialog and download events and workspace pane updates.

**Reconsider** The Mac browser is Chromium. Shared web views for plugin and sign-in content have different navigation and lifetime rules. Avoid inheriting their controls by accident.

## Parity check

Search terms use Google. Keep typed addresses out of remote suggestion requests. Ignore superseded results. A popup inherits the profile with independent navigation. A background tab goes beside the opener without taking focus. If the opener closes, discard a late placement.

Related Swift tests include [BrowserSuggestions](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/BrowserSuggestionsTests.swift), [BrowserPopup](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/BrowserPopupTests.swift), [WorkspaceBrowserLinks](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/WorkspaceBrowserLinksTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Panes` — [BrowserPane.swift](../../../apps/macos/Codevisor/Features/Panes/BrowserPane.swift), [BrowserCommands.swift](../../../apps/macos/Codevisor/Features/Panes/BrowserCommands.swift)
- `apps/macos/Codevisor/Chromium` — [ChromiumBrowserModel.swift](../../../apps/macos/Codevisor/Chromium/ChromiumBrowserModel.swift), [ChromiumBrowserToolbar.swift](../../../apps/macos/Codevisor/Chromium/ChromiumBrowserToolbar.swift), [ChromiumBrowserWindow.swift](../../../apps/macos/Codevisor/Chromium/ChromiumBrowserWindow.swift), [ChromiumPageFinder.swift](../../../apps/macos/Codevisor/Chromium/ChromiumPageFinder.swift), [ChromiumPageDialogs.swift](../../../apps/macos/Codevisor/Chromium/ChromiumPageDialogs.swift), [ChromiumViewport.swift](../../../apps/macos/Codevisor/Chromium/ChromiumViewport.swift), [ChromiumPageFreezer.swift](../../../apps/macos/Codevisor/Chromium/ChromiumPageFreezer.swift), [ChromiumDownloads.swift](../../../apps/macos/Codevisor/Chromium/ChromiumDownloads.swift), [ChromiumBrowserConnection.swift](../../../apps/macos/Codevisor/Chromium/ChromiumBrowserConnection.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI` — [BrowserAddressEditor+macOS.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/BrowserAddressEditor+macOS.swift), [BrowserSuggestions.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/BrowserSuggestions.swift), [BrowserHistory.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/BrowserHistory.swift), [BrowserCookieSync.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/BrowserCookieSync.swift), [BrowserPaneSync.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/BrowserPaneSync.swift), [BrowserFaviconStore.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/BrowserFaviconStore.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Browser.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Browser.swift)

[All areas](README.md)
