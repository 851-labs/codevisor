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

## Verified on Mac

On macOS 26.6.2, a disposable Swift-format profile kept its notification grant through a packaged Blood update.

- [x] Launch before the server is ready, then retry when it starts. Typing and ⌘, stayed out of the covered window.
- [x] Allow two recent projects together in Documents. Not Now skipped Downloads and Desktop. The answers survived a server restart.

- [x] Open a Swift-format client database with completed onboarding directly in the workspace, and skip setup again after restarting.

- [x] See the native Mac window buttons on first launch. After clicking Get Started, typing “hello” went straight into New Chat without clicking the composer.

![The first message after setup](screens/launch-first-message.png)

- [x] Start the packaged app while a stand-in for the server was away for four seconds and then brought its data to a new version. The mark stood alone, then each step came with its count.
- [x] Start it without a server, with one that had written down why it ended, and with a damaged file of data. After 20 seconds the first two said so, with Try Again and Continue Anyway. The third said it at once and offered the data folder. Try Again went on with the start once the file was repaired. A server that came late was taken without a click.

- [x] Open 3.4 GB and 1,700 chats of the published Swift version in the signed app. Nothing in them needs one of the steps that have a name, as those are for older versions. The server was busy all the same, for minutes on a slow disk, and after six seconds the page said that it takes a while and offered Continue Anyway. Most of that time went into a search that isn't made any more (#3630).
- [x] Keep the permissions of the Swift app in this one. Accessibility, Screen Recording and Full Disk Access were allowed in System Settings for the published Swift app, before a Blood version had ever been there. After dozens of updates in both directions, the signed Blood app took pictures of Calculator, recorded its window and pressed its buttons. macOS asked nothing, and the settings show all three as granted. Microphone, Desktop and Documents, which the Swift app had asked for, stayed allowed too. Those three were used by a stand-in with the same signature.

- [x] Open the sheet for Full Disk Access in an app that macOS had never seen. Not Now closed it and nothing asked again. Open… brought the right page of System Settings, and the small window with the piece to drag beside it. That window had the keyboard after a click, so the password for System Settings went nowhere. It can't take it any more. With the new window the first press dragged the piece into the list, and the password arrived where it belongs while the window was open.

- [x] Add that app with + in System Settings. macOS offered to quit and reopen it, and after the restart the settings of Codevisor said Granted. Until then the sheet goes on waiting, also after Later: macOS gives this access only to an app that starts anew, and doesn't tell the running one.
- [x] Press Report Issue… after a real failed start. Safari opened GitHub with the title and the versions filled in and a place for the error, and the draft stayed through the sign-in there.

Accessibility and Screen Recording on a Mac that never allowed them are in [computer-use.md](computer-use.md).

macOS asks once whether an app may see the screen without its window picker. It notes the answer under the identifier of the app in Applications, where the Swift app has it already, so nobody is asked again after the update. An app in another folder is asked for itself.

macOS knows an app by its identifier and the signature, which are the same in both, word for word. An app that is signed in another way, such as a development build, has to be allowed again.

![What the settings say after the update from the Swift app](screens/permissions-kept.png)

![Each step while the data is brought to a new version](screens/start-update.png)

![After six seconds without a server](screens/start-slow.png)

## Verified on Linux

Two scratch profiles made with the Swift migration SQL and its checksum opened straight into the workspace twice in each appearance, even though the server offered fresh setup. The completion flag, an unknown settings field, sound list, draft, preference, schema checksum and completed migration record survived.

A real local server found three project directories from synthetic harness histories. Both themes showed their names, the detected harness and the completed model lookup. A second scratch server used a private Git search directory for its installation probe. It reported Git missing, then ready after Git became available. The client resumed without a restart, showed the eight imported projects as names and a remaining count, and kept keystrokes out of the covered workspace.

The account and folder sheets keep the pending choice through repeated status events. A rejected transfer leaves Sign In and Not Now available. Sign In passes the Claude Code link to Settings only after the server accepts the answer. The settings open on the page of Claude Code, and the sign-in begins there by itself, as soon as the machine has said that nobody is signed in. Claude Code has two ways, so the person takes one, as in the Swift app, and the keyboard is on the first. Closing the settings before a page is open ends it, so no browser comes later. The sample service never changes an account or a folder.

Three fresh profiles on a new scratch server reached New Chat with Get Started, Return and keypad Enter. Each wrote the Swift completion field in client.sqlite. The two keyboard profiles opened directly in the workspace on relaunch. The server discovered a simulated harness and no recent projects. A server that had finished discovery on an earlier run returned only its completion marker and skipped the landing.

On Linux, two more fresh profiles used real scratch servers with a simulated harness. One harness delayed model responses by 24 seconds and the other returned a model error. Both reached Get Started, opened New Chat once and skipped setup after restart. Both runs showed the skipped indicator. A third fresh profile found three projects and loaded its models. Selecting ledger by keyboard started a chat in that project and the simulated harness replied. The client also tests its own deadline independently of the server.

Setup remembers answered folder and login questions for the current launch so a late broadcast cannot reopen them. A refused answer remains available for retry.

The four samples pause on the same names and stages as Swift. Run the client with `--samples --open launch-harnesses`, `launch-projects`, `launch-models` or `launch-ready`. The glass card uses the shared theme. Each row exposes its progress to screen readers, including the distinction between waiting and skipped.

Two scratch servers exercised slow and unavailable local startup. While the local server was paused, setup blocked typing and the Settings shortcut. Continue Anyway selected the other machine with no project. The late local response did not replace the remote workspace. With the local data folder empty, the remote chat still opened and the folder stayed empty. Restoring the local server let Try Again proceed. A fresh server on relaunch still offered setup.

Linux uses the compiled mark on a blue gradient tile in place of the Mac system icon. The card uses a lower glass lift than a floating menu. The stronger shadow extended beyond Swift’s card. The light and dark comparisons for loading models and ready each differed by 1.1% across the full window, including platform controls and text rendering.

The progress card uses Swift’s 440-point maximum width and 18-point indicators. Harnesses and recent projects use the longest list that fits, then a short list with the remaining count or just the total. The model check uses the live catalog and reports status without listing model names. The compiled mark keeps the icon visible when the app starts outside its source directory.

## Setup sheets

Chrome and Full Disk Access use the shared solid setup sheet and card. Chrome keeps the successful Opened step visible across connection checks. Done requires confirmation from the requesting machine. A folder action gives keyboard users an alternative to dragging the archive. Where the app cannot drag a file out, Set Up opens both locations for Load unpacked.

Use `./b drive start --samples --open check-the-picker-in-chrome` to exercise this sheet without installing anything. The sample simulates the connection.

A successful recent-project scan with no results shows a checkmark and “None found”. An empty circle next to “You’re all set” looked like unfinished work. A scan that is still running or failed keeps its own progress or error.

## Left

- [ ] (S) Transfer a real Claude Code sign-in once, and sign in with a real account once. Both were only tried with a made-up Claude Code.
- [ ] (S) Install Apple’s developer tools once on a Mac that has none, through Apple’s own installer.
- [ ] (S) Keep the window behind Chrome when the icon of the extension is dragged out of the sheet. It comes to the front at the press, so on a small screen it covers the page.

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

The main window draws only the startup screen until the local profile and server have answered. An ordinary start shows the mark alone, as in Swift, with a spinner after two seconds. The server of this computer may need a moment, so its silence says nothing for 20 seconds. After six, the page says that it takes a while and offers Continue Anyway, also when the server answers but is still busy and doesn't say with what. After 20 it says what is wrong, in the words that the server left in `server-startup.json`, and goes on by itself once the server answers. While the server updates its data, a card lists each step with its count. That decision lasts for this window. It does not write the onboarding setting, so a later launch can retry local setup. Only Get Started saves completion. If saving fails, setup stays up with a retry.

The installed Mac server uses the Swift application support folder. An explicit `--client-data` folder takes precedence. With a development server and no explicit profile, it uses an isolated folder under the server data directory. The client keeps these values in `client.sqlite`. When there is no such file, it makes one with the tables of the Swift app and the same entry in its migration ledger, so either app can open what the other made. The profile worker changes only the requested fields of the settings object. It never replaces an unreadable database with an empty one.

Show Data Folder opens the active client profile. Report Issue opens an editable draft with what happened and the versions of Codevisor and the system. The Swift report includes the error description. Blood leaves that text for the person to review and enter because it can contain file paths or private server details. Neither action posts an issue. An unsuccessful handoff stays on the failure screen and allows another attempt.

The questions about folders were tried on macOS 26 with the app in Applications and made-up projects on the Desktop and in Documents. After Allow, macOS asks in the name of Codevisor. Nobody answered for more than four minutes, and the sheet went on waiting. Yes added the projects, and No went on to the next folder without them. In Files & Folders of System Settings the person can change their mind, and the server reads the folder at once, although macOS says that the app has to quit first.

Before it asks, the app looks whether macOS has decided already, as after installing it again or with Full Disk Access. Then nobody is asked: what is allowed is added, and what is denied is left out. That was tried with the installed app too: Desktop was refused and Documents allowed, all data of the app was taken away, and the next first start asked nothing and added only the projects in Documents. Who adds a refused one by hand reads that macOS doesn’t let Codevisor read this folder, and where to allow it. Dots between the buttons say which question of how many it is, as in Swift.

Report Issue… can be pressed again after the browser didn’t open. That was tried with a browser that stayed blocked.

On a small computer an agent can take longer to answer than the server waits for it, which is 15 seconds. Then the page says “Codex is slow to answer” beside Loading models, goes on waiting, and Get Started can be pressed. The app asks again after 2, 4, 8, 16 and 30 seconds, as the Swift app does. Only when the agent is silent all that time the page says that it doesn’t answer, with Retry. New Chat and open chats do the same in the place of the model.

The Full Disk Access sheet waits for the Mac to report a grant. Its floating icon can be dragged into System Settings. The sheet also describes how to add the application with the keyboard. Blood uses the same system preflight as Swift. To avoid opening private files as a test, it offers a restart when the grant changed during this process. Development executables outside an application bundle and non-Mac hosts omit the permission.

Chrome setup follows the requesting chat. The setup sheet only appears for a visible chat and disappears when the server withdraws that request. Open Extensions, Show Folder and Open Web Store address the same machine as the request. Opening a destination leaves the question pending. A separate status check keeps the controls in place while waiting for a connection.

For unpacked extensions, the Mac can drag a downloaded archive from the sheet. Set Up also opens both the extension folder and the extensions page on the requesting machine. That gives people using the keyboard a path through Load unpacked. Codevisor never installs or removes a browser extension on its own.

This way, which only development builds offer, was tried by hand too, with a made-up agent. Open… brought Chrome’s Extensions page to the front. Chrome takes the icon only while its Developer mode is on, and says nothing otherwise, so the sheet asks for that. After the drop the sheet closed and the chat said that Chrome is connected. With such a copy still in Chrome, the released app says to remove it first, and once it was gone the sheet led only to the store.

The way through the store was tried by hand with the signed Mac app, a made-up agent that asked for Chrome, and a Chrome that had been installed after Codevisor started. Open Web Store opened the extension’s page in Chrome. After Add to Chrome and Add extension the sheet and the chat said within seconds that Chrome is connected, and the agent got its answer.
