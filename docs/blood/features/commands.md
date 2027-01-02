# Command palette, menus and keyboard navigation

## Find and execute

- ⌘K opens Command Palette. Search commands, aliases, section names, bots and workspaces, including archived or restoring destinations when available. Group by context, omit empty groups and show No matching commands or workspaces. Scroll long matches. ↑/↓ or ⌃K/⌃P and ⌃J/⌃N move, Home/End jump, Return accepts. Escape or outside click closes. Transfer focus to the destination.
- Include New Chat, New Bot, New Project, active workspace Pin/Unpin, Rename and Archive, sidebar/inspector visibility, direct inspector tabs, tab/split movement, creation, close and reopen. Expose file save only if possible and zoom actions only within limits. General offers Settings and Check for Updates. Developer Mode adds debug overlay with FPS, frame time, CPU and memory.
- Settings → Shortcuts lists grouped keycaps and context, including accessible labels. It is a read-only reference. Unbound actions remain available in menus or palette. When macOS keyboard navigation is disabled, repeated eligible Tab within 1.5 seconds offers Turn On or Not Now. Exclude sheets and responders that consume Tab.

## Menu and responder map

| Focus         | Actions                                                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| App           | ⌘, Settings, Check for Updates, ⌘Q Quit                                                                                          |
| File          | ⌘N New Chat, New Bot, New Project, ⌘T New Tab, ⌘W close, ⌘⇧T reopen, ⌘⇧A archive bot/workspace. Bot mode omits regular tab group |
| View/history  | ⌘B sidebar, ⌘⌥B inspector, ⌘⌥←/→ Bots/Code, ⌘[ and ⌘] back/forward                                                               |
| Workspace     | ⌘1–9 tabs, ⌘⇧[ and ⌘⇧] sidebar items/bots or tabs when hidden, ⌘⌥↑/↓ workspaces, ⌘⌥[ and ⌘⌥] splits, ⌘D right, ⌘⇧D down          |
| Edit          | ⌘F Find in File, Chat or Page. ⌘G and ⌘⇧G next/previous where available. ⌃G line, ⌘S save, ⌘L Add Selection to Chat              |
| Browser       | ⌘L location, ⌘⌥I developer tools, ⌘R reload, ⇧⌘R ignore cache, ⌘+/−/0 zoom                                                       |
| Simulator     | ⇧⌘H home, ⌘K keyboard, ⌘S screenshot, ⌘←/→ rotate                                                                                |
| Terminal      | ⌘K clear. Keep window and pane commands available                                                                                |
| Local editors | See composer, questions, files, previews and project browser for contextual keys                                                 |

## State and service

No palette endpoint. Derive actions from active scene, focus, available machines, navigation and bot events. Do not invoke stale actions after focus, visibility or read-only state changes. Query, highlight and overlay are presentation state. `keyboardNavigation.promptDeclined` in client preferences suppresses future prompts. macOS owns `AppleKeyboardUIMode`.

**Reconsider** A static shortcut list cannot explain every focus collision. Surface the current meaning of ⌘K, ⌘W, ⌘L and ⌘S in context.

## Parity check

Change focus from an editor to a chat while a find action is available. Reopen the palette and check its action, hint and destination together. Clear a search with no matches and verify grouped results return.

Related Swift tests include [Catalog](../../../packages/swift/Autocomplete/Tests/AutocompleteTests/CatalogTests.swift), [SidebarItemStepRoute](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/SidebarItemStepRouteTests.swift), [SearchHighlight](../../../packages/swift/Autocomplete/Tests/AutocompleteTests/SearchHighlightTests.swift).

## Swift references

- `apps/macos/Codevisor` — [MainWindowScene.swift](../../../apps/macos/Codevisor/MainWindowScene.swift)
- `apps/macos/Codevisor/Features/CommandPalette` — [CommandPalette.swift](../../../apps/macos/Codevisor/Features/CommandPalette/CommandPalette.swift), [CommandPaletteCatalog.swift](../../../apps/macos/Codevisor/Features/CommandPalette/CommandPaletteCatalog.swift), [CommandPalettePanel.swift](../../../apps/macos/Codevisor/Features/CommandPalette/CommandPalettePanel.swift), [CommandPaletteClickMonitor.swift](../../../apps/macos/Codevisor/Features/CommandPalette/CommandPaletteClickMonitor.swift), [PaletteDestinationsPublisher.swift](../../../apps/macos/Codevisor/Features/CommandPalette/PaletteDestinationsPublisher.swift)
- `apps/macos/Codevisor/Features/Shortcuts` — [ShortcutCatalog.swift](../../../apps/macos/Codevisor/Features/Shortcuts/ShortcutCatalog.swift), [ShortcutCatalog+PaneCommands.swift](../../../apps/macos/Codevisor/Features/Shortcuts/ShortcutCatalog+PaneCommands.swift)
- `apps/macos/Codevisor/Features/Sidebar` — [FileCommands.swift](../../../apps/macos/Codevisor/Features/Sidebar/FileCommands.swift), [PanelToggleCommands.swift](../../../apps/macos/Codevisor/Features/Sidebar/PanelToggleCommands.swift)
- `apps/macos/Codevisor/Features/Panes` — [BrowserCommands.swift](../../../apps/macos/Codevisor/Features/Panes/BrowserCommands.swift), [SimulatorCommands.swift](../../../apps/macos/Codevisor/Features/Panes/SimulatorCommands.swift), [WorkspaceLayoutCommands.swift](../../../apps/macos/Codevisor/Features/Panes/WorkspaceLayoutCommands.swift)
- `apps/macos/Codevisor/Features/Settings` — [ShortcutsSettingsView.swift](../../../apps/macos/Codevisor/Features/Settings/ShortcutsSettingsView.swift)
- `apps/macos/Codevisor/Features/KeyboardNavigation` — [KeyboardNavigationTabWatcher.swift](../../../apps/macos/Codevisor/Features/KeyboardNavigation/KeyboardNavigationTabWatcher.swift), [KeyboardNavigationPrompt.swift](../../../apps/macos/Codevisor/Features/KeyboardNavigation/KeyboardNavigationPrompt.swift)
- `apps/macos/Codevisor/Features/Debug` — [DebugMetricsOverlay.swift](../../../apps/macos/Codevisor/Features/Debug/DebugMetricsOverlay.swift)
- `packages/swift/Autocomplete/Sources/Autocomplete/macOS` — [Autocomplete+KeyMonitor.swift](../../../packages/swift/Autocomplete/Sources/Autocomplete/macOS/Autocomplete+KeyMonitor.swift)

[All areas](README.md)

## Left

What the Mac app does here and the new client doesn't yet, or what was only tried with made-up data. The first lines matter most.

- [x] (S) Mute and end a call from the keyboard on the Mac, where the panel of the call doesn’t take the keyboard. ⇧⌘M mutes, and both are in the palette and in a menu that is there during a call. Ending has no key, so that nobody does it by accident. The Swift app has no way either.
- [ ] (S) Listen to the window with Orca, along the path in [VOICEOVER.md](../../../apps/client/docs/VOICEOVER.md). Narrator has its own list in [WINDOWS.md](../../../packages/blood/docs/WINDOWS.md).
