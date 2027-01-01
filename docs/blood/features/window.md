# Window sizing, focus and feedback

## Resize without losing the task

- Default 1280×820. Track content width through resize and fullscreen transitions. Dock inspector until width drops below 960 points, restore above 1000. Dock sidebar until below 720, restore above 760. Keep previous state inside each gap. When undocked, ⌘B and ⌘⌥B open a 270-point leading or 300-point trailing drawer. Only one can be active. Click outside to dismiss. Redocking dismisses the corresponding drawer. Honor Reduce Motion.
- Honor the system title bar double-click choice (zoom, minimize or nothing) even over transcript chrome. Preserve light/dark appearance, including code highlight theme. Restore focus to the original field owner after a transient panel only if it still belongs to this window.
- Hold up to five workspace page slots, freeze hidden page sizes and discard evicted geometry. Keep active window, sidebar selection, focused pane and chat attention in agreement. Recalculate layout on return after width changes. Don’t expose hidden controls to keyboard navigation.
- Show notices distinctly from errors. Allow manual dismissal. Default to three visible entries and ten-second expiry. Coalesce a repeated latest error. Recovery actions for blocking startup failures remain reachable outside the banner system.

## Left

- [ ] (M) See what went wrong, or what changed, on a card at the top right: what and why, gone after ten seconds or with a click, and at most three at once. So far failures outside of the page in front stay silent.
- [ ] (S) Open the sidebar or the inspector in a narrow window as a rounded panel of glass over the dimmed page, 270 and 300 points wide. It is a flat one from edge to edge so far.
- [ ] (S) Find the window where the Swift app had it, with its size, display and full screen, after the first start of the new one. Tried with tests, not yet in the installed app.
- [ ] (S) Compare the whole window with its picture of the Swift app in a real window, with its traffic lights and round corners, in light and in dark.

## State and service

Client preference `sidebar.collapsed` and `workspace.inspectorPresented` are distinct from transient drawer visibility. User defaults provide `AppleActionOnDoubleClick` with older minimize fallback. Workspace selection persists through sidebar memory. No network dependency. Window resize, fullscreen and responder events apply equally in empty, fetching, offline, error, read-only and long-content views.

**Reconsider** Auto-dismissed errors may vanish before someone returns to the window. Keep consequential failures visible at the affected action.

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
