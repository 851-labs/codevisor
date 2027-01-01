# Launch, onboarding and permissions

## Launch and first use

- Cover content until the startup gate resolves. Separate local data open, migration, local server start and first launch. Show starting, unusually slow, Updating Codevisor/data progress or ready. Retain upgrade logs for issue reporting. Local data, upgrade and server failures have separate copy. Expose applicable Try Again, Report Issue, Show Data Folder or Continue Anyway without this Mac. Remote machines can remain usable.
- First run starts at Get Started. Return or keypad Enter advances from the landing screen. Prevent covered content receiving keystrokes. Show Finding your harnesses, Adding recent projects and Loading models with pending/running/done/skipped/failed states. Reveal completed workspace when ready. Handle a fast server and delayed work without double setup.
- Prompt for required project folder access including grouped project names, Allow, Not Now and waiting for macOS permission. Offer Claude Code login transfer, explain sign-out consequence, alternative Sign In and progress. If Git is missing offer Apple developer tools Install, waiting or installer failure.
- Computer Use needs Accessibility and Screen Recording. Guide to system controls, poll grant state and explain restart. Full Disk Access uses drag-to-list and system confirmation. Chrome connection offers Extensions, drag/install, existing extension replacement and connected state. These can occur after initial launch from tool requests.

## Relaunch and service

Client `settings.hasCompletedOnboarding` and server first-run answers, profile directory and migration record survive restart. macOS owns permission grants. Refresh on activation. Avoid repeating prompts for settled choices. No editing behind modal gates. Scroll lengthy project lists or failure detail.

GET `/v1/first-run`, POST `/v1/first-run/folders/{folder}` and `/v1/first-run/claude-code-login`. Coordinate server startup progress, health, harness lifecycle and navigation snapshots. Chrome setup uses `/v1/browser-use/extension/{install,folder,chrome,web-store,archive,icon}`.

**Reconsider** Getting past a slow local service and completing onboarding are different decisions. Preserve the ability to retry local setup after continuing remotely.

## Parity check

Try launch with setup already finished, a delayed local server and denied folder access. Keep the gate from stealing focus after dismissal. Verify the remote-only recovery path never creates a local project without access.

Related Swift tests include [FirstLaunchSetup](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/FirstLaunchSetupTests.swift), [LaunchGate](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/LaunchGateTests.swift), [FirstRunFolderAccess](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/FirstRunFolderAccessTests.swift).

## Swift references

- `apps/macos/Codevisor` — [AppDelegate.swift](../../../apps/macos/Codevisor/AppDelegate.swift), [AppRuntime.swift](../../../apps/macos/Codevisor/AppRuntime.swift), [AppUpkeep.swift](../../../apps/macos/Codevisor/AppUpkeep.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Launch` — [LaunchGate.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Launch/LaunchGate.swift), [LaunchTimeline.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Launch/LaunchTimeline.swift)
- `apps/macos/Codevisor/Features/Launch` — [LaunchFailureView.swift](../../../apps/macos/Codevisor/Features/Launch/LaunchFailureView.swift), [LaunchFailureButtons.swift](../../../apps/macos/Codevisor/Features/Launch/LaunchFailureButtons.swift), [LaunchDataUpdateView.swift](../../../apps/macos/Codevisor/Features/Launch/LaunchDataUpdateView.swift)
- `apps/macos/Codevisor/Features/FirstLaunch` — [FirstLaunchLanding.swift](../../../apps/macos/Codevisor/Features/FirstLaunch/FirstLaunchLanding.swift), [FirstLaunchKeyboard.swift](../../../apps/macos/Codevisor/Features/FirstLaunch/FirstLaunchKeyboard.swift), [FirstRunQuestionsGate.swift](../../../apps/macos/Codevisor/Features/FirstLaunch/FirstRunQuestionsGate.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/FirstLaunch` — [FirstLaunchSetup.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/FirstLaunch/FirstLaunchSetup.swift), [FirstLaunchReveal.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/FirstLaunch/FirstLaunchReveal.swift), [LiveFirstLaunchSetupWork.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/FirstLaunch/LiveFirstLaunchSetupWork.swift)
- `apps/macos/Codevisor/Features/FolderAccess` — [FolderAccessSheet.swift](../../../apps/macos/Codevisor/Features/FolderAccess/FolderAccessSheet.swift)
- `apps/macos/Codevisor/Features/ClaudeCodeLogin` — [ClaudeCodeLoginSheet.swift](../../../apps/macos/Codevisor/Features/ClaudeCodeLogin/ClaudeCodeLoginSheet.swift)
- `apps/macos/Codevisor/Features/GitRequirement` — [GitRequirement.swift](../../../apps/macos/Codevisor/Features/GitRequirement/GitRequirement.swift), [AppleDeveloperToolsInstaller.swift](../../../apps/macos/Codevisor/Features/GitRequirement/AppleDeveloperToolsInstaller.swift)
- `apps/macos/Codevisor/Features/Setup` — [ComputerUseSetupSheet.swift](../../../apps/macos/Codevisor/Features/Setup/ComputerUseSetupSheet.swift), [ChromeExtensionSetupSheet.swift](../../../apps/macos/Codevisor/Features/Setup/ChromeExtensionSetupSheet.swift), [FullDiskAccessSetupSheet.swift](../../../apps/macos/Codevisor/Features/Setup/FullDiskAccessSetupSheet.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+FirstRun.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+FirstRun.swift)

[All areas](README.md)

## Blood startup behavior

The main window draws only the startup screen until the local profile and server have answered. A slow or unreachable server offers Continue Anyway. That decision lasts for this window. It does not write the onboarding setting, so a later launch can retry local setup. Only Get Started saves completion. If saving fails, setup stays up with a retry.

The installed Mac server uses the Swift application support folder. An explicit `--client-data` folder takes precedence. With a development server and no explicit profile, it uses an isolated folder under the server data directory. When there is no Swift file, the client stores these values in `welcome.sqlite` so it cannot leave a partial Swift schema. The profile worker changes only the requested fields of the settings object. It never replaces an unreadable database with an empty one.

Show Data Folder opens the active client profile. Report Issue opens an editable draft with the platform and startup context. The Swift report includes the error description. Blood leaves that text for the person to review and enter because it can contain file paths or private server details. Neither action posts an issue. An unsuccessful handoff stays on the failure screen and allows another attempt.

The Full Disk Access sheet waits for the Mac to report a grant. Its floating icon can be dragged into System Settings. The sheet also describes how to add the application with the keyboard. Blood uses the same system preflight as Swift. To avoid opening private files as a test, it offers a restart when the grant changed during this process. Development executables outside an application bundle and non-Mac hosts omit the permission.

Chrome setup follows the requesting chat. The setup sheet only appears for a visible chat and disappears when the server withdraws that request. Open Extensions, Show Folder and Open Web Store address the same machine as the request. Opening a destination leaves the question pending. A separate status check keeps the controls in place while waiting for a connection.

For unpacked extensions, the Mac can drag a downloaded archive from the sheet. Set Up also opens both the extension folder and the extensions page on the requesting machine. That gives people using the keyboard a path through Load unpacked. Codevisor never installs or removes a browser extension on its own.
