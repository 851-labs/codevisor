# Bots, mascots and threads

## Create and maintain

- Switch with ⌘⌥←, return to Code with ⌘⌥→. New Bot from toolbar or menu has no default key. Start from empty selection, choose machine or sandbox profile, enter a nonblank name, edit mascot and choose harness/model. Show availability checking, no target, no signed-in harness, resolving models, saving and retry. Disable duplicate saves.
- Edit mascot color, headwear and eyewear including None and item colors. Preview while editing. Reflect activity, size, visibility and calls in avatar rendering. Preserve a static fallback. Edit existing identity or Fork to a new one. Check repository availability on the destination, support agent transfer choices, provision and verify sandbox identity before linking workspace. Retry partial setup.
- Manage attached Git projects, Add Project or New Project, clone missing copies, reject incompatible folders and respect removal restrictions. Handle no projects, no Git projects and missing machine.
- Group, reorder, pin and move bots using sidebar placement. Expand archived and custom sections. Edit, Fork, Archive (⌘⇧A), Unarchive or Delete with confirmation. Explain lost chat, worktrees and unpushed work. Report archive, restore and delete failures separately.

## Talk and inspect

⌘⇧[ and ⌘⇧] step bots. Rows distinguish no messages, preview, working, unread, needs input and failure. Open conversation, call, follow a thread with participant avatars or inspect a hosted agent. Return to bot from thread. Preserve open page per bot while navigating. Full Transcript opens separately and handles missing history. Bot home stays out of Code’s normal list. Use split layout without ordinary tabs.

## Relaunch and wire

Server stores bot identity, mascot, projects, agent and archive state. Client caches `bot-lists-v1` and conversation messages, syncs `bot-sections`, remembers collapsed sections and selection. Keep cached lists offline. Page older messages by cursor and deduplicate live arrivals.

GET/POST `/v1/bots`, PATCH/DELETE `/{id}`, POST `/{id}/fork` and `/{id}/projects`, DELETE `/{id}/projects/{project}`, GET `/{id}/threads`, `/v1/threads/{id}/messages` and `/v1/sessions/{id}/conversation`. Watch `bot.updated`, `thread.message`, `bot.message` and `navigation.changed`.

**Reconsider** A created bot can still be waiting for its sandbox link. Label recovery separately from creation so a retry cannot accidentally create a second identity.

## Parity check

Create without projects, edit just the name, remove the last project and fork with a different model and agent transfer. Unknown mascot parts fall back. Keep a pending agent while its project loads, fall back to conversation for an unavailable agent and forget archived agents.

Related Swift tests include [BotEditorModel](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/BotEditorModelTests.swift), [BotPages](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/BotPagesTests.swift), [BotThreadsModel](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/BotThreadsModelTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/BotList` — [BotListSidebar.swift](../../../apps/macos/Codevisor/Features/BotList/BotListSidebar.swift), [BotConversationRows.swift](../../../apps/macos/Codevisor/Features/BotList/BotConversationRows.swift), [BotSidebarRowActions.swift](../../../apps/macos/Codevisor/Features/BotList/BotSidebarRowActions.swift), [BotThreadScreen.swift](../../../apps/macos/Codevisor/Features/BotList/BotThreadScreen.swift), [BotTranscriptWindows.swift](../../../apps/macos/Codevisor/Features/BotList/BotTranscriptWindows.swift)
- `apps/macos/Codevisor/Features/Bots` — [BotEditorSheet.swift](../../../apps/macos/Codevisor/Features/Bots/BotEditorSheet.swift), [BotMascotEditorSheet.swift](../../../apps/macos/Codevisor/Features/Bots/BotMascotEditorSheet.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Bots` — [BotEditorModel.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Bots/BotEditorModel.swift), [BotProjectSetup.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Bots/BotProjectSetup.swift), [BotSandboxLaunch.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Bots/BotSandboxLaunch.swift), [BotMascotOptions.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Bots/BotMascotOptions.swift), [BotListModel.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Bots/BotListModel.swift), [BotThreadsModel.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Bots/BotThreadsModel.swift), [BotPages.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Bots/BotPages.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI` — [BotMascotActivitySource.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/BotMascotActivitySource.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels` — [BotConversationTimeline.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/BotConversationTimeline.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Bots.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Bots.swift)

[All areas](README.md)

## Blood client notes

The list labels working, unanswered and failed turns in words as well as color. Its keyboard selection moves within the existing virtual list. Only a visible working portrait requests frames, and Reduce Motion keeps the same face still. Bot homes contribute previews to Bots and stay out of Code.

The editor shows a live preview above the identity choices. Renaming needs no model discovery, so an existing bot can be renamed when its harness is unavailable. While a save is pending the row shows the edit over the latest server record. A refusal reveals that record again and keeps the draft available. Local lists, collapsed groups and selection live in the client cache.

Open a row menu with Shift+F10 or Control+Enter. Pinning moves a bot to a shared Pinned group above custom groups. Unpinning or ungrouping returns it to its machine. The same section and member records work in Swift. Empty groups stay available as move destinations in the menu. A folded section shows its count. An offline machine keeps its cached rows with an Offline label and disappears if it has none.

Projects can be managed from the bot page without opening the identity editor. A new folder or clone must be a Git repository on the destination before attachment. If setup succeeds and the checkout fails, retry attaches the existing project again. Removing the last checkout leaves the bot available.

Drag a bot within a section to reorder it or choose Move Up or Move Down from the row menu. Navigation supplies the bot workspace’s position and revision. The client patches just its sidebar order. Dragging a bot between groups changes membership too. Switching machines requires a fork, so a drop on another machine leaves the bot where it was.
