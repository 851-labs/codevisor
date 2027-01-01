# Sandboxes, profiles, backups and restore

## Left

Orchard is a simulation. These items stay open until the connected app works and its light and dark pictures match Swift.

- [ ] (M) See current availability for my saved provider sizes in New Chat. Live capacity waits for provider access.
- [ ] (L) Prepare a machine while I write and reuse it only for the same host, project and release channel. Release it when I switch. The Orchard tests cover interrupted preparation and changes of host, project or channel. Verification waits for provider access.
- [ ] (M) Keep my follow-up draft and selected model when a sandbox opens. Verification waits for provider access.
- [ ] (M) Read the last 2,000 setup log lines and see where a failed clone, missing folder or failed device link stopped. Verification waits for provider access.
- [ ] (M) Retry interrupted setup on the original machine. After a rejected start, send from New Chat to start fresh. Verification waits for provider access.
- [ ] (M) Check a lost reply, unknown machine, timeout or missing connection without renting twice or sending my first message twice. Verification waits for Swift pictures and provider access.
- [ ] (M) Keep working in the same chat as the machine appears, moves to a new device or reconnects. Explain why I cannot create a worktree there. Verification waits for Swift pictures and provider access.
- [ ] (M) Wake a paused machine by hand or by sending. Hold further messages until the same machine reconnects. Verification waits for Swift pictures and provider access.
- [ ] (S) Tell whether my machine failed, is being removed, was archived or has an unknown status and show the next safe action. Verification waits for Swift pictures and provider access.
- [ ] (M) Keep my grouped providers, other profiles and backups across restarts on my host or in Cloud. Account storage waits for provider access.
- [ ] (S) See what keys and sign-ins Cloud will hold and choose whether to enable sandboxes. Verification waits for Cloud access and a Swift picture.
- [ ] (M) Add my first provider from empty settings, pick a vendor, sign in and choose an eligible Mac or see why none is available. Sign-in waits for provider access and matching sheet styling from client-look.
- [ ] (L) Follow each provider’s setup steps, including required and advanced fields, generated values and host limits. Orchard filters the size menu by host. Verification waits for provider access.
- [ ] (M) See the current hourly price when I save a provider size, including a GPU. Live prices wait for provider access.
- [ ] (M) Start a chat from my rebuilt image. Verification waits for provider access.
- [ ] (M) Load or retry integrations, turn them on or off, choose a project and repository and add or replace a GitHub token. Verification waits for provider access.
- [ ] (L) Connect a bundled plugin or HTTPS MCP server with a label, account and bearer token or OAuth sign-in. Tell me when a plugin is missing. Verification waits for provider access.
- [ ] (M) Confirm revocation, keep unrelated sign-ins and explain refused integration changes. Verification waits for provider access.
- [ ] (M) Pick a saved profile for a bot and keep my edits if its machine cannot start.
- [ ] (M) Check each machine’s version, see partial or missing reports, review update details, apply an update and check again after a failure. Verification waits for provider access.
- [ ] (M) Retrieve an archived chat from a second authorized device. Verification waits for provider access.
- [ ] (L) Open a restored chat on a new machine with its messages and model. Verification waits for provider access.
- [ ] (M) Open an older backup and share a checkpoint with another account device. Tell me which device must open it first.
- [ ] (M) See affected workspaces before deleting a provider and its profiles, archive them together and block removal of a size still in use. Verification waits for provider access.
- [ ] (M) Confirm removing a running machine separately from deleting a saved chat and recover if either operation fails. Verification waits for provider access.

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

## Starting and archiving a sample chat

Choose ledger and Linux in New Chat, then pick Haiku and send. For a longer start,
use Linux · Setup timeout. The title and temporary sidebar row follow the prompt
and the selected project. After 30 seconds, Check Status opens the original machine.
The temporary row disappears when its workspace arrives.

Use Archive Workspace from the menu, sidebar or keyboard. Orchard asks where the backup
can be saved before offering to end the machine. Cancel keeps the chat open. Confirming
removes the machine and keeps the backup in Settings → Sandboxes. A local workspace
continues to use the ordinary archive. The extra confirmation explains which work is lost
without asking someone to leave their chat or guess whether the provider will be removed.

## Reviewing the vendor chooser and New Chat

Run `./b pictures --headless --scale 2 settings-provider-new sandbox-clone sandbox-full`.
The vendor chooser has a plain Cancel on the left. The New Chat pictures open ledger
with the saved Orchard profile. Check the machine chip and the failure or capacity notice.
An early Send can fall back to the local host before discovery finishes, so these scenes
let the sample provider prepare the checkout while the draft stays editable.

## Trying setup in Blood

In `./b client --samples`, open the machine menu in New Chat. Orchard is an in-memory provider.
Linux and Private repository prepare when selected. The other sample profiles wait for Send so a test can reach each
recovery screen directly. Private repository fails during clone, Interrupted setup stops the machine,
Offline never connects, and Unconfirmed start loses the acknowledgement. Paused waits for Wake.
For a saved Cloud profile, Advanced reveals the optional custom image. Clear it to go back to
the provider image. The menu shows CPU, memory, GPU and price before committing a change so
I can compare sizes without changing the saved profile. A Mac host only offers compatible sizes.
The Dockerfile sheet copies text. Orchard never runs the installer or builds an image.

A failed private checkout leaves the editor in place while I check repository access or choose a different size.
After Send the failed step opens its log and offers Retry Setup on the reserved machine. This extra action
avoids a second rental. The Setup timeout sample keeps its machine silent for 30 seconds. Check Status
checks the same reservation. A late timer cannot expire another request.

Full, unavailable and missing-host profiles show the reason before Send. Reselecting a blocked size checks again without losing the draft. Manage Sandboxes opens settings from the notice. Swift only labels full profiles in the menu. Orchard names the two other problems there too so keyboard and screen reader users can find a working size without trying each one.

The harness and model are taken from the composer at Send, even for an already prepared machine.
A failed preparation keeps that choice for Retry Setup. The workspace title uses the first line
of the message. The chat keeps the entire prompt. Orchard remembers the harness and model per chat,
including later model choices. Archiving records those choices with the checkpoint.
During startup a separate composer holds the next message. Enter cannot send it or retry the first
one. Once the chat appears the client saves the draft against the actual machine and chat IDs.

The primary action names the operation because another start could rent a second machine.
After a lost acknowledgement, Check Status reads the existing allocation. Retry Setup resumes it.
Reconnect waits for that machine. Only a rejected request goes back to profile selection.
Failure opens the log, with the recovery buttons above it so long output cannot hide them.

## Settings in the sample app

Open Settings → Sandboxes. Orchard keeps its state in memory until the app closes.
Use only sample values. The generated provider key, GitHub token and plugin credentials are
stand-ins. The settings page never contacts a provider. The profile chooser in the sample
client reads back the profiles saved here.

Orchard Cloud accepts a nonblank sample token. Use made-up text. Back and Cancel
discard the value, and Add Provider checks only that a value was entered. The host
chooser comes before sign-in so a Mac can be selected without a Cloud token.

Other Profiles lists sizes with no provider. Choose a provider there to recover one.
Failed backup checks appear in Chat Backups with Check Again. The machine stays
available until the backup check succeeds and the person confirms Archive.

Open a profile to change its name, image or size. Return or leaving a field saves it.
Back and Escape return to the list. Choose Edit… under the provider to find Provider
settings, Integrations, Profile options, running sandboxes and Chat Backups. Profile
options includes prices, Git preinstallation and sample controls. Keeping those controls
on the provider page leaves the everyday profile editor as compact as the Swift one.

Editing one provider shows just its running machines. Account backups remain available
from every provider, and each restore choice names its provider and price. Settings search
includes profiles that lost their provider.

Orchard accepts made-up values in the masked GitHub and MCP fields. Only the fact that a
value was added survives submission. Editing the server address or OAuth client clears the
old sign-in. Duplicate labels require Edit Plugin so adding a connection cannot silently
replace another account.

While a provider or profile is in use, the page names each workspace and offers Archive.
Review All Backups checks every machine for a provider and lists the workspaces before
Archive All. A changed list requires a fresh review. Provider deletion remains separate
because archiving a chat should not silently delete a reusable configuration. Paused workspaces count too.
Orchard checks the backup before offering to remove the machine. A late refusal restores
the previous settings. Removing a machine without a backup and deleting an existing backup
have separate confirmations, so each can name what is lost.

Use Details to check a version and Update to apply the available release. In Chat Backups,
a device without a copy sees instructions instead of destructive actions. Restore creates
a new workspace, leaving the original checkpoint available to its recipients. If Sandboxes is still
open, the client opens the restored workspace once its machine is online and the chat is present.

## Pausing a sample chat

Start a sample chat on Linux. In Settings → Sandboxes → Edit…, choose Pause on that workspace.
The machine stays in the sidebar with a hint to send a message. Wake in Settings
and sending from the conversation both reconnect the same machine. Messages stay
in the sending queue until it answers. The first message starts the wake, and
more messages join the same queue.

Details shows release notes and Update for a running machine or Wake when paused.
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

When the original workspace disappears, the client can follow the same chat ID to one online
sandbox. Two possible destinations leave it waiting. This avoids opening a different chat
with the same title or sending the draft again. Removing a machine offers a new profile,
an archive opens Chat Backups, and an unknown state checks the same allocation.

Adjust the palette is an older mock backup. Restoring it or sharing it with Studio
upgrades the saved message to a checkpoint. A refused restore leaves the original
in place. Earlier layout belongs to Studio and must be shared from that device.
