# Window sizing, focus and feedback

## Resize without losing the task

- Default 1280×820. Track content width through resize and fullscreen transitions. Dock inspector until width drops below 960 points, restore above 1000. Dock sidebar until below 720, restore above 760. Keep previous state inside each gap. When undocked, ⌘B and ⌘⌥B open a 270-point leading or 300-point trailing drawer. Only one can be active. Click outside to dismiss. Redocking dismisses the corresponding drawer. Honor Reduce Motion.
- Honor the system title bar double-click choice (zoom, minimize or nothing) even over transcript chrome. Preserve light/dark appearance, including code highlight theme. Restore focus to the original field owner after a transient panel only if it still belongs to this window.
- Hold up to five workspace page slots, freeze hidden page sizes and discard evicted geometry. Keep active window, sidebar selection, focused pane and chat attention in agreement. Recalculate layout on return after width changes. Don’t expose hidden controls to keyboard navigation.
- Show notices distinctly from errors. Allow manual dismissal. Default to three visible entries and ten-second expiry. Coalesce a repeated latest error. Recovery actions for blocking startup failures remain reachable outside the banner system.

## Verified on Mac

- [x] See the whole window of the packaged app beside the Swift one, light and dark. The traffic lights, the bars and the three parts of the window are in the same places. That Mac always shows scroll bars, and macOS 26 rounds the corners more than the newer macOS of the Swift picture.

- [x] Find the window where the Swift app had it, also on a second screen, and there again at the next start. Without that screen it comes to the main one. The window of the Swift app was a stand-in that macOS treats the same, and the second screen was a virtual one. After full screen both apps open as a window, because macOS doesn’t bring back full screen either.

![The Swift app at the left, this client at the right, light](screens/window-light.png)

![The Swift app at the left, this client at the right, dark](screens/window-dark.png)

## Left

Nothing that I know of. Somebody who switches misses nothing here.

## State and service

Client preference `sidebar.collapsed` and `workspace.inspectorPresented` are distinct from transient drawer visibility. User defaults provide `AppleActionOnDoubleClick` with older minimize fallback. Workspace selection persists through sidebar memory. No network dependency. Window resize, fullscreen and responder events apply equally in empty, fetching, offline, error, read-only and long-content views.

Auto-dismissed errors could vanish before someone returned to the window. In Blood the ten seconds only run while the window is in front, and a card about data that couldn’t be saved stays until it is saved or closed. Parts give what went wrong to `State.tell` in `apps/client/window/flows/windows/cards.blood`, and say it at their own place where they have one.

## Parity check

Collapse both columns, toggle each drawer and widen through both restore thresholds. Check that only one drawer shows at a time, the docked choices survive and text stays anchored after reflow.

Related Swift tests include [PageDeck](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/PageDeckTests.swift), [ErrorReporting](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/ErrorReportingTests.swift), [TranscriptViewportResizePolicy](../../../packages/swift/TranscriptKit/Tests/TranscriptKitTests/TranscriptViewportResizePolicyTests.swift).

## Swift references

- `apps/macos/Codevisor` — [MainWindowScene.swift](../../../apps/macos/Codevisor/MainWindowScene.swift)
- `apps/macos/Codevisor/DesignSystem` — [AppWindowRoot.swift](../../../apps/macos/Codevisor/DesignSystem/AppWindowRoot.swift), [AdaptivePanelLayout.swift](../../../apps/macos/Codevisor/DesignSystem/AdaptivePanelLayout.swift), [WindowFocusReturn.swift](../../../apps/macos/Codevisor/DesignSystem/WindowFocusReturn.swift), [ThemedRoot.swift](../../../apps/macos/Codevisor/DesignSystem/ThemedRoot.swift), [ErrorBannerLayer.swift](../../../apps/macos/Codevisor/DesignSystem/ErrorBannerLayer.swift)
- `apps/macos/Codevisor/Features/Sidebar` — [RootSplitView.swift](../../../apps/macos/Codevisor/Features/Sidebar/RootSplitView.swift), [RootSidebarVisibility.swift](../../../apps/macos/Codevisor/Features/Sidebar/RootSidebarVisibility.swift)
- `apps/macos/Codevisor/Features/Navigation` — [WindowNavigation.swift](../../../apps/macos/Codevisor/Features/Navigation/WindowNavigation.swift)
- `apps/macos/Codevisor/Features/Session/WorkspaceDeck` — [WorkspaceDeckSizes.swift](../../../apps/macos/Codevisor/Features/Session/WorkspaceDeck/WorkspaceDeckSizes.swift)
- `apps/macos/Codevisor/Features/Session/Transcript` — [TitlebarDoubleClickAction.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/TitlebarDoubleClickAction.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore` — [ErrorReporter.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ErrorReporter.swift)

[All areas](README.md)
