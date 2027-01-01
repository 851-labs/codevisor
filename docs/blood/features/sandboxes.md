# Sandboxes, profiles, backups and restore

## Configure

- Settings → Sandboxes. Show consent for cloud-held keys and sign-ins, enabling, no providers, vendor chooser, eligible Mac selection or none available. Separate provider account from reusable profiles and running instances. Load vendor-defined steps, required and advanced fields, generated values and host maximums. Show cost including GPU while running, image preinstall instructions and copy. Save, edit, confirm deletion of profile or provider with profiles. Handle in-use constraints and failed changes.
- Integrations show loading/retry, enabled/disabled, project name and repository, GitHub token add/replace, bundled plugin or HTTPS MCP, label, account, optional bearer or required OAuth fields. Revoke with confirmation. Preserve saved values on unrelated edits. Report failed cloud changes and missing bundled plugins.
- Check versions per sandbox, distinguish checking, up to date, partial/no version, update available, Details, apply, failed and Check Again. Long lists group by provider with Other Profiles and Chat Backups.

## Run and restore

- Choose profile for new chat or bot. Check availability, unavailable/full and no eligible host. Prewarm and stage matching project, abandon stale preparation when target changes. Create, bootstrap, sync, clone, choose harness, join account, verify device and claim workspace. Show setup logs. Handle timeout, unknown machine, missing folder, failed clone and link failure.
- Ready instances act as machines. Paused chats offer Wake, including on send. Wait for reconnect. Prevent duplicate starts while waking. Distinguish failed, destroying, archived and unknown. Archive checks precede disposal. Keep saved chat on authorized devices, support older backups and sharing checkpoints with account devices. Restore into a new sandbox, reconnect workspace and catch up. Explain when another signed-in device must open a backup. No dedicated global shortcut.

## State and service

Persist account/provider, profile, environment, instance and workspace association at the selected host or cloud. Keep archive data and device recipients separate from transient prewarm. Follow roster, navigation, sync and update events and poll readiness.

Both `/v1` and cloud `/api` expose `/sandbox-providers`, `/sandbox-accounts` (ID, maximums, cascade), `/sandbox-profiles` (ID, availability), `/sandboxes` (ID, wake, workspace, harness). Cloud adds sandbox `/archive-check`, `/update`, `/update/apply`, `/api/sandbox-consent`, `/api/sandbox-environment` with git, projects and plugins, `/api/sandbox-devices`, `/api/sandbox-archives/{id}/recipients` and `/api/sandbox-projects`.

**Reconsider** Provider deletion, destroying a running environment and removing a backed-up chat are easy to confuse. Show affected workspaces before confirmation.

## Parity check

A rejected start can return to New Chat, and resending creates a fresh sandbox. Some cloud setup failures retry in place. Sandbox chats refuse new worktrees. Match prewarm by target, project and release channel. Buffer up to 2,000 setup log lines. Follow workspace relocation after a device joins.

Related Swift tests include [SandboxFailedSend](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/SandboxFailedSendTests.swift), [SandboxPrewarm](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/SandboxPrewarmTests.swift), [SandboxSessionRelocation](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/SandboxSessionRelocationTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Settings/Sandboxes` — [SandboxesSettingsView.swift](../../../apps/macos/Codevisor/Features/Settings/Sandboxes/SandboxesSettingsView.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Sandboxes` — [SandboxSettingsModel.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Sandboxes/SandboxSettingsModel.swift), [SandboxProviderRemoval.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Sandboxes/SandboxProviderRemoval.swift), [SandboxMachinePower.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Sandboxes/SandboxMachinePower.swift), [CloudArchivedSandboxes.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Sandboxes/CloudArchivedSandboxes.swift), [SandboxArchiveMigration.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Sandboxes/SandboxArchiveMigration.swift), [SandboxPackageOpener.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Sandboxes/SandboxPackageOpener.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Sandboxes` — [SandboxEnableScreen.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Sandboxes/SandboxEnableScreen.swift), [SandboxVendorChoicePage.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Sandboxes/SandboxVendorChoicePage.swift), [SandboxProviderFields.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Sandboxes/SandboxProviderFields.swift), [SandboxProfileFields.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Sandboxes/SandboxProfileFields.swift), [SandboxIntegrationSheet.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Sandboxes/SandboxIntegrationSheet.swift), [SandboxUpdateSection.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Sandboxes/SandboxUpdateSection.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Session` — [SessionController+SandboxPrewarm.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+SandboxPrewarm.swift), [SessionController+SandboxPower.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+SandboxPower.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [RoutedSandboxClient.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/RoutedSandboxClient.swift), [CloudSandboxClient.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CloudSandboxClient.swift), [CodevisorServerClient+Sandboxes.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Sandboxes.swift)

[All areas](README.md)

## Trying setup in Blood

In `./b client --samples`, open the machine menu in New Chat. Orchard is an in-memory provider.
Linux prepares when selected. The other sample profiles wait for Send so a test can reach each
recovery screen directly. Private repository fails during clone, Interrupted setup stops the machine,
Offline never connects, and Unconfirmed start loses the acknowledgement. Paused waits for Wake.
The capacity and missing-host examples reject the request before allocating a machine.

The primary action names the operation because another start could rent a second machine.
After a lost acknowledgement, Check Status reads the existing allocation. Retry Setup resumes it.
Reconnect waits for that machine. Only a rejected request goes back to profile selection.
Failure opens the log, with the recovery buttons above it so long output cannot hide them.

## Settings in the sample app

Open Settings → Sandboxes. Orchard keeps its state in memory until the app closes.
Use only sample values. The generated provider key, GitHub token and plugin credentials are
stand-ins. The settings page never contacts a provider. The profile chooser in the sample
client reads back the profiles saved here.

Open a profile to change its name, image or size. Return or leaving a field saves it.
Back and Escape return to the list. Choose Edit… under the provider to find Provider
settings, Integrations, Profile options, running sandboxes and Chat Backups. Profile
options includes prices, Git preinstallation and sample controls. Keeping those controls
on the provider page leaves the everyday profile editor as compact as the Swift one.

While a provider or profile is in use, the page names each workspace and offers Archive.
Swift can archive several workspaces as part of deleting a provider. Orchard asks separately
because removing each sandbox loses unpushed changes. Paused workspaces count too.
Orchard checks the backup before offering to remove the machine. A late refusal restores
the previous settings. Removing a machine without a backup and deleting an existing backup
have separate confirmations, so each can name what is lost.

Use Details to check a version and Update to apply the available release. In Chat Backups,
a device without a copy sees instructions instead of destructive actions. Restore creates
a new workspace, leaving the original checkpoint available to its recipients.

## Pausing a sample chat

Start a sample chat on Linux. In Settings → Sandboxes → Edit…, choose Pause on that workspace.
The machine stays in the sidebar with a hint to send a message. Wake in Settings
and sending from the conversation both reconnect the same machine. Messages stay
in the sending queue until it answers. The first message starts the wake, and
more messages join the same queue.

Remove Sandbox is under Details. Keeping permanent removal away from Pause and
Archive avoids a row of five controls and makes room to explain the missing backup.

## Bots

In New Bot, open Machine and choose a Sandbox entry. The list comes from the same
sample account as New Chat. A bot gets its own host and bot directory. The regular
bot save runs only after a host has been reserved. A refusal leaves the name and
mascot available to edit. Connected clients never offer these sample hosts.

## Reproducing startup failures

In Settings → Sandboxes → Edit…, open a row under Profile options and change Sample startup. Prepare ahead
is the normal path. Each failure leaves the message in the draft or on the setup
screen with a recovery action. The setting is specific to the sample provider.

| Sample result                                                                         | Next step                                                   |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Capacity, unavailable provider, missing host, rejected request, machine being removed | Pick a profile before starting again.                       |
| Clone, folder or device link failure, machine stopped                                 | Retry setup on the original machine.                        |
| Timeout, unknown machine, lost reply, unknown state                                   | Check the existing allocation before sending anything else. |
| No connection                                                                         | Reconnect without starting another machine.                 |
| Archived                                                                              | Open Sandboxes to find a chat backup.                       |
| Paused                                                                                | Wake the machine.                                           |

Sample version can start with an incomplete report. Check Again fills in the missing
parts, then offers the update. Choosing the missing Calendar plugin in Integrations
simulates a refused save and preserves existing sign-ins.

A client attached to a scratch server starts with consent and an empty simulated
account. The preconfigured Orchard account is part of the sample app.

When a provider reports success but the workspace has not appeared after 30 seconds,
New Chat offers Check Connection. It keeps watching for the same workspace and chat
even if the original host disappears. This avoids starting another machine or sending
the first message twice when the device list arrives late.

Adjust the palette is an older mock backup. Restoring it or sharing it with Studio
upgrades the saved message to a checkpoint. A refused restore leaves the original
in place. Earlier layout belongs to Studio and must be shared from that device.
