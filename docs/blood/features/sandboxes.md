# Sandboxes, profiles, backups and restore

## Left

Orchard is the made-up provider of the sample app. These items stay open until the connected app works and its light and dark pictures match Swift.

- [x] (M) See in New Chat which of my profiles are full or can’t start now, and why.
- [x] (L) Prepare a machine while I write and reuse it only for the same host, project and release channel. Release it when I switch, when I don’t send for ten minutes and when I quit.
- [x] (M) Write my next message and choose another model while a sandbox is set up, and keep both when the chat opens.
- [x] (M) Read the last 2,000 setup log lines and see where a failed clone, missing folder or failed device link stopped.
- [x] (M) Retry a failed setup on the same machine, or take the message back and start fresh.
- [x] (M) Check a lost reply, unknown machine, timeout or missing connection without renting twice or sending my first message twice.
- [x] (M) Send files and pictures with my first message to a sandbox.
- [x] (S) Hear it where I archive when a sandbox couldn’t be deleted and goes on costing money, and try again.
- [x] (S) Call off a sandbox that is still being set up, or whose setup failed, and not pay for it.
- [x] (M) Go on in the same chat when its machine drops out and comes back, with what I sent meanwhile.
- [x] (S) Keep the chat in front when its sandbox moves to a new device, and go on with what I wrote meanwhile.
- [x] (M) Wake a paused machine by hand or by sending. Hold further messages until the same machine reconnects.
- [x] (S) Tell whether my machine failed, is being removed, was archived or has an unknown status and show the next safe action.
- [x] (M) Keep my providers and profiles across restarts and on my other devices.
- [x] (S) Find the chats of archived sandboxes in the archive, by their own names.
- [x] (S) Read that Cloud keeps my keys and sign-ins, and choose whether to enable sandboxes.
- [x] (M) Add my first provider from empty settings: pick who it is, sign in, and go on with the first profile.
- [x] (S) Choose which of my Macs runs the sandboxes, or see that none can.
- [x] (L) See what each provider wants to know, with its required and advanced fields, its limits and why it refused.
- [ ] (S) See what a GPU costs per hour while I choose one. Built, and waits for a trial with a provider that has GPUs.
- [x] (M) Start a chat from an image of my own.
- [x] (M) Pick a saved profile for a bot and keep my edits if its machine cannot start.
- [x] (M) Check each machine’s version, see partial or missing reports, review update details, apply an update and check again after a failure. Tried with real sandboxes: one with the Cloud’s runner went from one Alpha to the next in about four seconds, and a message that was written right after the click arrived. Tried with two local servers whose answers about updates were made up: versions side by side, a machine that said only a part, a failed update with its details, and trying again. On Alpha the update is only offered once #3930 is merged.
- [ ] (S) Update a sandbox while its agent works, and have it finish its answer and then take my waiting message. The update pauses the agent, and the message waits in the queue. Whether the answer goes on afterwards isn’t known: the stand-in agent can’t continue one, so it needs a trial with a real agent.
- [x] (S) Restore a chat on a second device that was signed in when it was archived.
- [x] (L) Restore a chat on a new sandbox, with its messages, and go on with it.
- [x] (S) Hear that this device has no key for a chat, and where to restore it instead.
- [x] (M) See how many profiles and workspaces go with a provider before I delete it, and what is lost.

## Configure

- Settings → Sandboxes. Show consent for cloud-held keys and sign-ins, enabling, no providers, vendor chooser, eligible Mac selection or none available. Separate provider account from reusable profiles and running instances. Load vendor-defined steps, required and advanced fields, generated values and host maximums. Show cost including GPU while running, image preinstall instructions and copy. Save, edit, confirm deletion of profile or provider with profiles. Handle in-use constraints and failed changes.
- Integrations have no page on a computer, as in today's Mac app, where only the iPhone has one. The server of the computer uploads its Git sign-ins, projects, plugins and accounts to the Cloud by itself (`environment-upload.ts`), so a sandbox has what the computer has.
- New Chat and New Bot list machines and sandbox profiles, never a sandbox that is already there, as in today's app. It belongs to the chat or bot that it was made for, so nobody has to read why it can't have a worktree.
- A running machine has no button of its own to remove it, as in today's app: archiving its chat or deleting its bot ends it, and a card says it when it stays.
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
removes the machine and keeps the backup. A local workspace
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

## Settings → Sandboxes

The list asks the cloud, as the person who is signed in, and the server of this computer for what runs on
a Mac. What both know is there once. `client.providers` has the model and `client.providers.settings` the pages.
Which fields there are, their limits and their choices come from the provider's definition in
`packages/sandboxes`, so a new provider needs no change in the client.

A new provider is asked for its key, and then for its first profile, because nobody can rent without one.
A change on the page of a profile is saved when the field is left. In a sheet the button saves. A key is
only in its field until it is sent, and the field says “Saved” afterwards. A refusal stands at its field
when the server names one, and above the fields otherwise.

Before a provider goes, the app counts its profiles and the workspaces in its machines and says what is
lost. If a machine can't be deleted, the provider stays and the reason is above the list with Try Again.
A machine that outlived its archived chat stays in the list under Chat Backups, also with Try Again. The app
looks for some minutes after archiving, and a card says it when the machine stays.

In the sample app Orchard takes any key and rents nothing. What is changed there lasts until the app closes.

## Chats whose sandbox is gone

Only the cloud has them. The machine sealed them for the person's computers and apps before it went, so the
cloud can't read them. `client.saved_chats` lists them in the archive. `client.saved_chats.live` opens them
with the key of this app to read the name, and hands that key on: to the person's other devices, and to the
new machine when one is restored. Every look does that again, so a restart of the app in the middle only
delays it. A restore looks for a machine that was already rented for the chat before it rents one.

A device that wasn't signed in when a chat was archived has no key for it. It shows the name of the sandbox,
and Restore says where to do it instead. A development app gets a new key at each start.

## Pausing

Wake in the chat and sending a message both bring back the same machine. Messages stay in the sending
queue until it answers. The first message starts the wake, and more messages join the same queue.

## Bots

In New Bot, open Machine and choose a Sandbox entry. The list comes from the same
sample account as New Chat. A bot gets its own host and bot directory. The regular
bot save runs only after a host has been reserved. A refusal leaves the name and
mascot available to edit. Connected clients never offer these sample hosts.

## Reproducing startup failures

Each sample profile is named after what happens when it starts. Linux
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

When a provider reports success but the workspace has not appeared after 30 seconds,
New Chat offers Check Connection. It keeps watching for the same workspace and chat
even if the original host disappears. This avoids starting another machine or sending
the first message twice when the device list arrives late.

When the original workspace disappears, the client can follow the same chat ID to one online
sandbox. Two possible destinations leave it waiting. This avoids opening a different chat
with the same title or sending the draft again. Removing a machine offers a new profile,
an archive opens Chat Backups, and an unknown state checks the same allocation.
