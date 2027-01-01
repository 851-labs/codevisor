# Menu bar, Dock and app lifetime

## Start and leave

- Swift prompts for a restart when switching menu bar mode. Blood switches immediately. Explain that chats keep running. Enabling stops normal chat alerts on this Mac. Cancel leaves current launch behavior intact.
- Start with status icon and no restored main window. Menu offers Open Codevisor, Settings and Quit Codevisor. Reopen shows the main window. Give the app a Dock presence while it has an app window and return to accessory mode when the last qualifying window leaves. Closing a window is separate from quitting. Screen sharing has its own host indicator.
- Regular mode presents main window (1280×820 initial size, minimum content size) and Settings. Preserve single-instance behavior, activate an existing instance and tolerate release of the previous launch lease. Handle ⌘, Settings and ⌘Q Quit. Ask before quitting includes Do not ask me again and Cancel. Avoid duplicate alerts, account for external quit events and development bypass. Allow browsers to finish termination.
- Offline or still starting, opening uses the same launch and recovery gates. No content list, read-only mode or additional status-menu shortcut.

## Verified on Mac

- [x] Start in menu bar mode with no window. Opening and closing a window added and removed the Dock icon. Cancelling Quit left the menu available.
- [x] Choose Open Codevisor or Settings and type immediately. The composer and the settings search field received the first keystroke.
- [x] End the app with its window open from a script, as the Dock does, as macOS does before it logs out or restarts, and with SIGTERM, each with an agent at work and a message half written. It ended by itself each time, and the message was there after the next start.
- [x] Quit in the menu bar, with its question, from the main window, the settings, the pages of the first start, and after the settings were closed with ⌘W.

![Commands available with no window open](screens/menu-bar.png)

![Typing into Settings after opening it from the menu](screens/menu-search.png)

## Left

- [ ] (S) Turn on "Open at login" in the installed app and find Codevisor open after logging in. So far macOS was only asked for it by tests that stand in for it.
- [ ] (S) Restart Codevisor with the button in its settings, after allowing something that macOS only gives to an app that starts anew. The button says that it can't yet.
- [ ] (S) Quit with a web page open that asks before it closes, without losing what was typed there. This waits for client-files.

## State and wire

Standard user defaults `CodevisorRunsInMenuBar` or legacy `CodevisorRunsAsSandbox` enable this mode. Switching writes the former and removes the latter. Client settings store quit confirmation. Menu actions are local AppKit launch, reopen, window and termination events. No dedicated server route.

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
