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

## Left

- [x] Open Full Transcript in a separate window and see when history is unavailable.
- [x] Attach an existing Git project, create or clone one and remove the last project. Explain blocked removals and incompatible folders.
- [x] Use bots on another machine, keep cached bots while offline and catch up on changes when it reconnects.
- [x] Fork across machines and find or clone missing repositories on the destination.
- [x] (L) Start a bot in a sandbox, verify its destination and retry a failed workspace link without making a second bot.
- [x] Let a bot blink and look at the pointer, and show that it talks to another agent or waits for one.
- [x] See in the conversation with a bot what it needs of you, and go there: sign in, switch the account, connect a plugin, allow Computer Use or Chrome, and wake its sandbox. The same in a chat beside a bot, and for the files and pictures in the archive and in the readers.

What only the window can do for a chat is one type, `client.conversation.Errand`. Every page that shows a chat hands it on with the machine of the chat, and `State.run_errand` of the window does it. A page with a new kind of chat doesn't build until it says what becomes of each answer of the conversation. The conversation with a bot has only what was said, so it takes the last turn's need from the session (`State.open_need`).

On Linux a scratch server exercised creating a bot without projects, saving model options, renaming it and changing its hat, forking with a different model, archiving and restoring it, reopening the last bot, switching with the keyboard and returning to an open thread. The same run covered pinning, grouping, reordering, sending, stopping and reading. A reply sent through the server’s session messages route appeared as unread and cleared on opening. The preview prefers the most recent bot reply, even after a newer outgoing message. Before the first reply, a saved public question or attachment name takes the place of “No messages yet”. On Linux the same single question appeared in the sidebar and conversation after restarting at 900 points wide.

Dragging a bot between groups persisted after restart. The server returned the selected face, hat, glasses and colors after a save, and the accessories were gone after choosing None. Cancel restored the earlier selections. A reply with a picture loaded a thumbnail and opened the window’s Preview. A refresh after 52 messages caught up across a missing page while keeping the older cached rows. Refused moves still need fault testing.

On a scratch server, requests for input and approval and a failed turn each changed the sidebar as the events arrived. With reduced motion, two captures of a working face were identical. Resizing a split, entering a thread and returning preserved the divider position. Moving the second pane kept the chat open. Renaming the bot updated its pane title without losing the draft or the neighboring tab.

Swift comparisons cover the list, conversation, split, thread, New Bot, Edit Bot and Edit Mascot in both appearances. The plain name field keeps a keyboard ring so Tab always shows which control is active. The sample model catalog differs by harness. The shared chat controls, accessory shapes and sheet spacing still differ. The 2× Linux pictures check the body against light and dark backgrounds. A working bot moves only while visible and with motion enabled.

The open bot turns its eye to the pointer and leans a little while that moves, and looks ahead again about two seconds later. A bot holds a phone while it talks to another agent, and looks at its watch while agents that it started still work. It blinks while it moves. The Swift app lets every bot breathe and blink all the time. Here one that does nothing or waits keeps still, so that a window nobody uses draws nothing. With Reduce Motion the faces change but don’t move. The steps in between, such as picking up the phone, are left out.

## Swift references

- `apps/macos/Codevisor/Features/BotList` — [BotListSidebar.swift](../../../apps/macos/Codevisor/Features/BotList/BotListSidebar.swift), [BotConversationRows.swift](../../../apps/macos/Codevisor/Features/BotList/BotConversationRows.swift), [BotSidebarRowActions.swift](../../../apps/macos/Codevisor/Features/BotList/BotSidebarRowActions.swift), [BotThreadScreen.swift](../../../apps/macos/Codevisor/Features/BotList/BotThreadScreen.swift), [BotTranscriptWindows.swift](../../../apps/macos/Codevisor/Features/BotList/BotTranscriptWindows.swift)
- `apps/macos/Codevisor/Features/Bots` — [BotEditorSheet.swift](../../../apps/macos/Codevisor/Features/Bots/BotEditorSheet.swift), [BotMascotEditorSheet.swift](../../../apps/macos/Codevisor/Features/Bots/BotMascotEditorSheet.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Bots` — [BotEditorModel.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Bots/BotEditorModel.swift), [BotProjectSetup.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Bots/BotProjectSetup.swift), [BotSandboxLaunch.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Bots/BotSandboxLaunch.swift), [BotMascotOptions.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Bots/BotMascotOptions.swift), [BotListModel.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Bots/BotListModel.swift), [BotThreadsModel.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Bots/BotThreadsModel.swift), [BotPages.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Bots/BotPages.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI` — [BotMascotActivitySource.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/BotMascotActivitySource.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels` — [BotConversationTimeline.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/BotConversationTimeline.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Bots.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Bots.swift)

[All areas](README.md)

## Blood client notes

A local fork starts with Transfer All Agents on, as in Swift. Turning it off says who keeps the agents. On a Linux scratch server a hosted agent stayed with the source on the first fork and moved to the second fork. Inspecting it and going back preserved the bot and file split. Archiving it during inspection restored those same two panes. The deletion warning names the bot and explains the loss of unpushed work. Disconnecting the scratch server during deletion kept the bot. Retrying after reconnecting showed the confirmation again and removed only the confirmed fork.

A server-attributed greeting adds a centered Bot created marker at the beginning of the conversation. The creation time is available to screen readers. The first public message starts its own local time group. On Linux two scratch questions had one time heading between them and the marker in light and dark, including after reopening.

New Bot groups models by signed-in harness and starts with its current model. On Linux the scratch server stored a different model chosen with the keyboard. With its test harness disabled, New Bot showed the empty state and Edit Bot still saved a new name. Rechecking availability kept the draft while the harness came back. Disconnecting during a rename left the name editable. One click on Try Again saved the corrected name after reconnecting.

To change a bot’s instructions, split the conversation, choose File and open AGENTS.md. Edit the Notes section below the server-managed instructions. Two successive edits saved to the scratch bot’s own workspace. Swift also uses the workspace file. Edit Bot changes a connected session’s model and parameters immediately, using the same picker state as the chat. A scratch bot retained a new model, reasoning effort and speed after reopening.

The shared transcript draws outgoing messages in the accent color and replies in bubbles. Both direct conversations and threads show local time on the first message and after gaps over fifteen minutes. A scratch server delivered a reply after an eighteen-minute gap. Its timestamp and both sides of the conversation stayed in place after splitting. The comparison sample keeps the bot working to cover the animated face and stop control.

On a Linux scratch server, Retry submitted one more copy of the failed question, kept a different draft intact and went away while the bot worked. Retry requires the latest public question to match the session’s retryable prompt by ID. Full Transcript stays read-only. Hiding the sidebar shows the face and name above the conversation. Opening a split leaves the name in its pane header.

With no saved selection the detail says “No Bot Selected”. Returning to Bots reopens the selected conversation. Swift’s blue “default” label identifies a development worktree. It is independent of bot sections.

The list reserves two lines for the preview and uses the typing bubble while working. Screen readers hear “Working”. Unlike Swift’s single waiting label, a question and a request for approval have distinct text. An unread bot has a blue dot at the left of its face until selected. Keyboard stepping wraps through visible bots and skips Feed. Only a visible working portrait requests frames, and Reduce Motion keeps the same face still. Bot homes contribute previews to Bots and stay out of Code.

The editor shows a live preview above the identity choices. Renaming needs no model discovery, so an existing bot can be renamed when its harness is unavailable. While a save is pending the row shows the edit over the latest server record. A refusal reveals that record again and keeps the draft available. Local lists, collapsed groups and selection live in the client cache.

Open a row menu with Shift+F10 or Control+Enter. It has Mark as Read or Unread, Edit, Fork…, Move to Section and Archive, as in Swift. Sections stay above the loose bots, and the same section and member records work in Swift. Empty sections stay available as move destinations in the menu. A bot that an earlier version of this app pinned stays in Pinned until it moves to a section or to No Section.

Archive and Unarchive don’t ask, as each undoes the other. The list shows the change at once. If the bot was on screen, the one that moves up into its place opens, else the one above. Several can be archived in a row. If a machine refuses, the bot comes back with the reason under “Retry archiving”. Delete… is in the menu of an archived bot and asks first. A folded section shows its chevron under the pointer, as in Code. While a machine is away its bots stay where they are in the list, paler, and a screen reader says that the machine is offline. Connecting again changes nothing in the list.

The docked sidebar identifies the current bot. With the sidebar hidden, the avatar and name sit in the toolbar. New Bot is beside the sidebar control. Back takes its place inside a thread or a hosted session. The inspector holds threads, agents and More and opens independently of Code’s inspector. More and the row menu both open the editor. Projects is a shortcut to that same sheet. The mascot picker keeps a separate draft so Cancel restores the previous appearance without losing a typed name.

Project changes take effect immediately. A new folder or clone must be a Git repository on the destination before attachment. If setup succeeds and the checkout fails, retry attaches the existing project again. Removing the last checkout leaves the bot available.

Drag a bot within a section to reorder it. Navigation supplies the bot workspace’s position and revision. The client patches just its sidebar order. Dragging a bot between sections changes membership too. Switching machines requires a fork, so a drop on another machine leaves the bot where it was.

The conversation and its full session view share the ordinary chat component. The bot layout has a 36-point Message field and a separate round attachment button. It grows with the draft and keeps the ordinary composer’s stop control and Escape shortcut. The typing bubble in the sidebar carries working status without adding a Thinking line to the conversation. A bot’s public history comes from its conversation endpoint. Sending, retrying a refused message and stopping a turn use the ordinary session service. The bot messages endpoint posts as the bot and is never used to submit a user prompt. Full Transcript opens in a window of its own, one for each bot, and is read-only. It goes on while another bot is selected or the main window is closed, and says when the chat of the bot is gone. Opening it again brings it to the front. Threads are read-only too. The shared transcript shows the speaker above a group, a 28-point portrait beside its final bubble and the local time at the start or after a gap over 15 minutes. The speaker name stays out of copied Markdown. On a Linux scratch server the reply was selectable, the accessibility tree named the speaker, and Back returned to the same conversation. A missing portrait uses initials. A hosted agent uses its own chat session. The phone belongs to the conversation and hides during a call with this bot.

Each opened bot keeps its page while switching. The list cache includes up to 100 recent conversation messages per bot. An earlier page uses the oldest sequence as its cursor and merges with live arrivals by sequence. The server remains the source for full transcripts and thread history.

Public bot messages arrive on the ordinary session socket. The machine socket carries thread messages and navigation. The public conversation shows delivery status only for prompts submitted there, so internal events such as attaching a project stay in Full Transcript. An incoming message and the queue can mention the same prompt before it starts. They share one row.

With two scratch servers and a connection that could be cut, a bot was renamed, another was made and a third one replied while their machine was away. All three showed a second after it was back. A message written meanwhile said “Waiting to send” and went out by itself. The conversation says “Machine offline”, and an edit sheet or a page that failed while the machine was away asks again without a click. A new bot and a fork get their id before the machine hears of them and keep it through every try, so a lost answer leaves one bot and not two. If the bot shows up in the list of its machine before the answer does, the sheet closes.

Fork Bot offers every machine that is online. The models, the mascots and the finished fork are those of the chosen one, and the request goes to the machine of the bot. When that other machine lacks a repository of the bot, the sheet of a new chat sets it up first, with the sign-in to Git, and the fork goes on by itself. Giving up there returns to the form.

Add Project lists the Git repositories of the bot’s machine and then those that only other machines have, which are cloned first. New Project… opens the same sheet as in Code, on the machine of the bot. A folder without Git or on another machine is refused with the reason.

New Bot and Fork Bot list the sandbox profiles under the machines. The bot’s machine is rented when the person presses Create, and the sheet says what happens until the bot is there. Cancel gives the machine back, and so does everything that goes wrong before there is a bot: the sheet then has what the person wrote. The machine is asked for without an agent, because the Cloud’s small runner knows no bots. Once the bot is there, its workspace is linked, and a failed link is tried again for the same bot. Deleting the bot deletes its machine.
