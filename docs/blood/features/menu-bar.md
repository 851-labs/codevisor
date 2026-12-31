# Menu bar, Dock and app lifetime

## Start and leave

- General → Menu bar mode prompts Restart or Cancel for both directions. Explain that chats keep running. Enabling stops normal chat alerts on this Mac. Cancel leaves current launch behavior intact.
- Start with status icon and no restored main window. Menu offers Open Codevisor, Settings and Quit Codevisor. Reopen shows the main window. Give the app a Dock presence while it has an app window and return to accessory mode when the last qualifying window leaves. Closing a window is separate from quitting. Screen sharing has its own host indicator.
- Regular mode presents main window (1280×820 initial size, minimum content size) and Settings. Preserve single-instance behavior, activate an existing instance and tolerate release of the previous launch lease. Handle ⌘, Settings and ⌘Q Quit. Ask before quitting includes Do not ask me again and Cancel. Avoid duplicate alerts, account for external quit events and development bypass. Allow browsers to finish termination.
- Offline or still starting, opening uses the same launch and recovery gates. No content list, read-only mode or additional status-menu shortcut.

## State and wire

Standard user defaults `CodevisorRunsInMenuBar` or legacy `CodevisorRunsAsSandbox` enable this mode. Switching writes the former and removes the latter before relaunch. Client settings store quit confirmation. Menu actions are local AppKit launch, reopen, window and termination events. No dedicated server route.

**Reconsider** The Dock icon can disappear on closing the final window. Make continued background operation and the menu’s Quit action discoverable.

## Parity check

Launch in menu bar mode, open only Settings, then close it. Verify status item remains, Dock presence follows windows, reopening targets the existing instance and canceling quit leaves it available.

Related Swift tests include [AppInstanceLease](../../../packages/swift/CodevisorCoreMac/Tests/CodevisorCoreMacTests/AppInstanceLeaseTests.swift), [AppSettingsQuitConfirmation](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/AppSettingsQuitConfirmationTests.swift).

## Swift references

- `apps/macos/Codevisor` — [main.swift](../../../apps/macos/Codevisor/main.swift), [MenuBarMode.swift](../../../apps/macos/Codevisor/MenuBarMode.swift), [MenuBarCodevisorApp.swift](../../../apps/macos/Codevisor/MenuBarCodevisorApp.swift), [MenuBarMenu.swift](../../../apps/macos/Codevisor/MenuBarMenu.swift), [MenuBarIcon.swift](../../../apps/macos/Codevisor/MenuBarIcon.swift), [MenuBarDockIcon.swift](../../../apps/macos/Codevisor/MenuBarDockIcon.swift), [MainWindowOpener.swift](../../../apps/macos/Codevisor/MainWindowOpener.swift), [MainWindowScene.swift](../../../apps/macos/Codevisor/MainWindowScene.swift), [AppDelegate.swift](../../../apps/macos/Codevisor/AppDelegate.swift)
- `apps/macos/Codevisor/Features/Settings` — [MenuBarModeRow.swift](../../../apps/macos/Codevisor/Features/Settings/MenuBarModeRow.swift)
- `packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Updates` — [AppInstanceLease.swift](../../../packages/swift/CodevisorCoreMac/Sources/CodevisorCoreMac/Updates/AppInstanceLease.swift)
- `apps/macos/Codevisor/Features/Updates` — [AppRelauncher.swift](../../../apps/macos/Codevisor/Features/Updates/AppRelauncher.swift)

[All areas](README.md)
