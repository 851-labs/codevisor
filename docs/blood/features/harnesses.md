# Harness installation, profiles and sign-in

## Maintain agents

- Settings → Harnesses or Manage Harnesses. Show global and per-machine availability, connected and offline machines, detecting, built-in, missing, CLI launch failure, installed source, version unknown, checking, current and update available. Distinguish bundled app, standalone binary, package manager and installer. Install where supported, copy manual command, retry, rescan or update. Preserve CLI prerequisites and global uninstall confirmation. Chats and accounts remain.
- Add, label, select, use, sign out or remove accounts. Show local versus shared/external credentials. Distinguish verifying, signed out, expired, canceling, switching, removing, confirmation timeout and failed verification. Guide browser sign-in, code copy, authorization response or key entry. Imported credential files can fail validation. Removing a shared credential affects all machines, local sign-ins remain.
- OpenCode supports default and named profiles with add, rename, switch and confirmed remove. Manage providers within profile. Pi has provider accounts. Search long provider lists, distinguish no providers from loading or failed. Pick authentication method, follow multi-step prompts, replace or remove credential. Keep unavailable shared sign-ins manageable on their source machine.
- New project discovery can offer importing existing agent sessions. Show only if candidates exist, Import or Not Now. No dedicated global harness shortcut. Changes refresh active pickers without invalidating already open histories.

## Persistence and service

Host owns installation, native profiles and active account. Sync `harnesses`, `harness-accounts`, `harness-shared-accounts` and `harness-credentials` separately. Keep secrets out of presentation caches. Login attempts expire. Observe `harness.lifecycle.updated`, `harness.auth.updated`, `harness.notice` and `sync.changed`.

Under `/v1/harnesses` list with optional lifecycle, `/rescan`, `/check-updates`, `/auth/refresh`, `/{harness}/{agent-sessions,install,update,bundled-app,bundled-app/update,shared-accounts,accounts}`. Account suffixes `activate`, `auth/probe`, `login`, `login/{flow}/answer`, DELETE flow, `logout`. Providers under `pi/providers` and `opencode/accounts/{id}/providers`, provider login and removal, `{pi,opencode}/auth-flows/{id}` with answer/cancel. Reconcile through `/v1/sync/{harnesses,credentials}/reconcile`.

**Reconsider** A working CLI, selected account, valid provider and available model are independent. Show the specific missing step instead of one unavailable badge.

## Sign-in from Settings

The client asks the chosen machine for its methods. New fleet accounts use the shared
account service. Existing local accounts keep their machine-specific route, even when
the same harness has shared accounts. An API key or returned code goes in the request
body. The client never saves either as a Settings preference.

A browser can finish on a temporary profile. Follow its flow ID and check the requested
account or its newly authenticated replacement. Adding an account can leave the
previous one in use. Choose Use to switch in that case. After two minutes,
Check Again looks for confirmation without creating another account or starting
another login. Cancelling dismisses the prompt and asks the machine to stop that flow.

## Installation and discovery

The switch changes whether new chats offer a harness. It keeps the installation.
Add and Uninstall use the same synced preference as Swift. A rejected preference
restores the previous value. Try Again repeats the change the person asked for.

An entry in the server catalog can be enabled by default even if the machine has
never installed it. Look Again rescans each reachable machine. It sits above the
catalog because a long list of uninstalled agents hid the action below the fold.

## Providers and profiles

Manage Providers opens on the selected machine. In OpenCode it also belongs to the
active profile. Each profile keeps its own sign-ins. Search by name or provider ID,
choose a method, then answer the questions the provider asks. Entering a new key
for an existing connection replaces the saved key. Removal needs confirmation.

Some versions of OpenCode repeat the code prompt while checking the answer.
Settings checks that attempt again until it finishes. A late reply cannot replace
the provider list for another profile.

## Recovery and shared sign-ins

Cancelling a browser prompt stops that attempt. If the machine keeps the new
empty account, starting again in this window reuses it. Settings never silently
deletes a profile. Sign-ins from a file loads provider names and credential types
on request. The worker reports malformed files without passing file contents to
the page.

After saving an installation preference, Settings asks each reachable machine to
apply the synced catalog. Its response can explain why a chat needs to finish.
The machine row stays visible during removal and refreshes until the program
has gone. While this window is open, each offline machine keeps the last saved
choice for each harness. When the machine answers again, Settings asks it to
apply the synced catalog. Reading progress never repeats the installation.

## Checking a machine

Open the harness title for details or shared accounts. Manage opens the full
page. It keeps repair, sign-out and uninstall separate from the switch, which
only changes what appears in New Chat. Select a machine to see the actions for
its harness. An account with an expired sign-in can sign in again without
creating a new account.

The built-in integration and the executable it finds are separate. Details
shows the executable path and how it was installed when the machine provides
them. Settings also offers Copy Command for a manual installation hint.
A missing version or an unanswered check cannot mean “Up to date”. While the
server is pausing chats for an update, only the affected harness and machine
show that wait. Try again rescans a repaired executable.

Project import lives in [Projects](projects.md). The project flow offers earlier
sessions in that folder and lets the person skip importing.

## Left

## Parity check

Check shared and machine-only sign-ins side by side. Remove shared credentials, switch profiles and reload. Retain independent local sign-ins. Distinguish stale account state from a missing CLI.

Related Swift tests include [HarnessAccountsStore](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/HarnessAccountsStoreTests.swift), [HarnessProviderAccounts](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/HarnessProviderAccountsTests.swift), [HarnessSharedCredentials](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/HarnessSharedCredentialsTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Settings` — [HarnessesSettingsView.swift](../../../apps/macos/Codevisor/Features/Settings/HarnessesSettingsView.swift), [HarnessFleetPresenter.swift](../../../apps/macos/Codevisor/Features/Settings/HarnessFleetPresenter.swift), [HarnessDetailSheet.swift](../../../apps/macos/Codevisor/Features/Settings/HarnessDetailSheet.swift), [HarnessInstallHintRow.swift](../../../apps/macos/Codevisor/Features/Settings/HarnessInstallHintRow.swift), [HarnessAuthenticationView+Actions.swift](../../../apps/macos/Codevisor/Features/Settings/HarnessAuthenticationView+Actions.swift), [OpenCodeProfilePicker.swift](../../../apps/macos/Codevisor/Features/Settings/OpenCodeProfilePicker.swift), [OpenCodeProviderAuthenticationView.swift](../../../apps/macos/Codevisor/Features/Settings/OpenCodeProviderAuthenticationView.swift), [PiProviderAuthenticationView.swift](../../../apps/macos/Codevisor/Features/Settings/PiProviderAuthenticationView.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Services` — [HarnessAccountsStore+Authentication.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/HarnessAccountsStore+Authentication.swift), [HarnessAccountsStore+Providers.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/HarnessAccountsStore+Providers.swift), [HarnessSharedCredentials.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/HarnessSharedCredentials.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI` — [HarnessProviderChooser.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/HarnessProviderChooser.swift), [HarnessSharedCredentialEditor.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/HarnessSharedCredentialEditor.swift), [HarnessUninstallDialog.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/HarnessUninstallDialog.swift)
- `apps/macos/Codevisor/Features/Settings/Views` — [HarnessLoginStepSheet.swift](../../../apps/macos/Codevisor/Features/Settings/Views/HarnessLoginStepSheet.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Harnesses.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Harnesses.swift)

[All areas](README.md)
