# Transcript, find, selection and rich output

## Read and navigate

- Show an empty chat, cached history while connecting, mounted conversation, earlier-history loader, reconnecting or syncing, removed chat with Reset Tab, unavailable agent or read-only archive. Page from newest backwards (initial 8, older 16). Merge pages by identity with live edits. Keep the visible anchor when prepending, resizing, loading images or collapsing output.
- Follow the bottom during streaming only while following. Allow reading above it, Scroll to bottom, selection across virtual rows and large text, keyboard ↑/↓, Home/End and Page Up/Down. Preserve positions across workspace changes. Keep hover, selection, links and text measurement correct during live markdown updates.
- Edit → Find in Chat (⌘F), ⌘G/⌘⇧G or Return/⇧Return move between hits, Esc closes. Show no results, current highlight and scroll matches into view. Copy selected text, copy message from eligible user, pending or bot bubbles. Add to Chat (⌘L) creates quotes. Selecting a quote reveals and highlights its source or reports Original message not found.

## Row inventory

- Render author, user text and attachments, quoted prompts, pending send and queue states. Stream assistant prose, headings, nested lists, tables, links, code with language highlighting and copy, inline media and file references. Keep very wide code readable. File rows handle loading, missing, offline, preview and Open. Image generation has progress, cancel, failed and result. Developer → iOS Distribution enables build cards. On Mac show title, version and iPhone handoff. At expiry replace the action with a request for a new build. The iPhone owns the actual download.
- Thinking, Working, elapsed Worked for, compacted context and earlier steps have distinct disclosure behavior. Expand a turn, implementation, earlier history, grouped calls or individual call independently. Fetch input/output details lazily. Show truncated start, Show full/less, no output, exit status, diff preparation, running, blocked, success, failure and cancellation. Preserve nested tool relationships and [child agent navigation](agents.md). Show workflow steps, app and skill identity, failure detail, compaction and fork markers.
- Show plans, goals, answer summaries, setup and plugin cards, inline apps, sandbox starting/logs, paused/Wake, authentication and quota notices. Surface job and background-task completion/failure, restart, plugin events, answer delivery, bot creation, thread messages and limit reset without treating these as user prompts.

## Storage and service

Keep the source of each loaded message. Prepare Markdown near the reader and release it as the message leaves that range. Copy, selection and links can still read a distant row on demand. When reading history, incoming words outside the prepared rows wait for layout until the reader returns. A selection ending in that answer keeps its document so that it follows edits. The reading line follows the same character when Markdown closes. Quotes and work rows keep the formatting they came with. When something in a chat changes, the page hears of all rows that stay in one entry, from the first to the last. They aren’t looked at and aren’t copied. Before, each page of history made several lists of all rows, and a tool that said how far it is did the same. What only few messages have, such as an action card, a generated picture or the record of an integration, lies behind a pointer.

Server history plus local client transcript and attachment caches survive restart. Disclosure flags live per presentation, search and selection are transient. GET `/v1/sessions/{id}/transcript?before=…&limit=…`, item `/{item}/details` and `/{item}/body` for large content. Session `events/socket` supplies `session.output`, `session.updated`, errors and attention. GET `/v1/files/{id}`, `/v1/tool-icons/site`, `/v1/tool-icons/app` and `/v1/tool-icons/mcp/{id}`.

**Without the machine.** Everything that was read of a chat stays on this computer, up to 400 messages each of the chats of the last 30 days and up to 64 MB ([the rule](sync.md#what-the-client-keeps-on-disk)), and the steps of every answer that was opened. Without its machine, a chat opens with that after a restart. Scrolling back goes on from disk, and above the first message that was never read here stands “Older messages come once the machine is back”. Steps that were never opened give the reason too. Once the machine is back, the new messages join below and the reader stays in place. When so much happened meanwhile that messages are missing between, only the new ones show. Of an attachment, what was shown is there: a thumbnail, and the original if it was opened. An empty chat keeps its field and the draft, with “Machine offline” above it.

**Opening work during a reply.** Hold the reading position at the click, even when the answer is still growing. The first frame can show a short loading line and leave the reader at the end. Ignore an end notification while that disclosure is open so the arriving output cannot push the button away. Scrolling, going to the end or folding the work releases the hold.

**Steps that go on.** A light passes over the line of a step while it runs, as in the Swift app, and over that of a folded group while one of its steps does. An edit shows its lines and its changes from the start, also while it waits for an answer to “Allow these file edits?”. One that was refused or failed says so behind its title and keeps its changes. The same goes for a command that never ran.

**When the turn ends.** Its work folds into one line. If somebody has opened a step in it, it stays open, and what they read stays where it was. The Swift app folds it anyway.

**Copying commands.** Keep the exit code in the disclosure title so a failed command is identifiable while folded. The selectable terminal block contains the command and its output without status labels. A copied script should be usable without first removing a heading or an exit code.

**Long messages.** Put Show full message above a shortened prompt or answer so it stays within reach when reading from the start. Fetch the remaining content on demand and swap the full text into the same row once all pages arrive. This keeps Find, selection and Copy on the same text and avoids moving the reader for each page. Show less drops the loaded body. A short message can also have a text resource, so compare its UTF-16 length with the resource size before offering the control.

**Reading with a screen reader.** Its cursor knows only what is in the tree, so there is always something beyond the window: a window of messages on each side, and one message more however long those are. The page follows the cursor and keeps a quarter of the window in front of it, and older messages load on the way back. Every paragraph, list item, heading, link, row of a table and button is an element, in the order of the text. Code of more than six lines is one element to step past, or to go into and read line by line. The next heading, link and message before and after all of that are there too, however far away, so the cursor can jump through the whole chat. The page follows a growing answer only until what the cursor is on would leave the window. An answer that is done is announced with its first sentences, and the cursor stays where it is. Older messages come 400 rows before one gets there, as only what has come has headings to find, and the last message and the first that has come are always one jump away. Who enters the chat begins with the first element in sight, and the page stays as soon as the cursor is on the messages. Pictures are read where they stand in the text. Without a screen reader nothing of this is laid out.

**Find in Chat.** Count matches in every page. The window sends the worker its local rows and the stored item ID at the history boundary. GET `/v1/sessions/{id}/transcript/search?q=…` counts non-overlapping occurrences in message source. With `window=1` the server returns at most 128 messages per batch, newest first, with a count and the next exclusive `before` cursor. The worker checks formatted candidates against the same visible text as selection, so link destinations stay hidden. On machines without search, the worker scans regular pages. Selecting a result loads through its message and opens the full body when necessary. Keep the ordinal within the message so a repeated word still lands on the right occurrence after a prepend.

Find counts Markdown in answers, including code and table cells. The count excludes questions, quoted prompts and folded work, just as in Swift. Quote lookup can still start on either side of the conversation. The current result stays orange while the others are yellow, even across a selection. The glass covers only the 340 by 36 point capsule. Results stay clear of it without extending the header blur over the text. In a split the capsule can cover nearly the whole line. Keep the first line being read below the 60 points reserved for Find, and clip scrolling messages there so they never show through the controls.

**Copying bubbles.** The menu on a prompt copies the complete text with the full words of any quotation. This keeps the source tags out of the clipboard. Within selected text the menu keeps the selection instead, so a right click does not discard a range spanning several messages.

**Finding an original.** A quote can point beyond the history on screen. Offer Load Earlier Messages while there are older pages and Retry Finding Original if the machine stops answering. This keeps a connection failure from looking like a deleted message. If the original survives an edit that changed the quoted words, go to the message without highlighting an unrelated copy. On reconnect, check the fresh history before waiting for the old page. A task link can also retry a lost page or failed tool details.

**Files of an answer.** A picture or video stands where the answer names it, on lines of its own, and a link to a file stays a link that opens it beside the chat. The server says how large each is, so its room is there before it is loaded and the words don't move. In a table a picture stands in its cell, as large as the column lets it be and at most 320 by 360 points. A file that the answer doesn't name stands under the words, and so does one that it names only in a heading. While the answer is still written, its pictures have a place and wait for the server's copy. What the server has no copy of comes from the machine of the chat by its path, and what was seen last stays when the file or the machine is gone. The Swift app shows only the words of such a picture. A 3D model shows a still of 480 by 360 pixels, which the viewer of models draws in a page that nobody sees. It is kept beside the copy of the model, and one model is drawn at a time. If nothing can be loaded, the place says why and names the file. In a message of a bot a file stands between its bubbles, without words under it, and the files that it doesn't name come after the last bubble. There a picture on the web shows when it stands alone, as in the Swift app. A picture on the web stays a link with its words, and nothing is fetched. Only in a table it is, as in the Swift app, and a click opens its page.

**File and child links.** Open a line with `path:42` or `path#L42` and select a range with `path#L42-L44`. A second link visits the same editor without losing drafts. Agent steps with a child chat id open that chat through navigation history. Back returns to the expanded step. A nested run without its own chat stays in the work disclosure.

**Attachments.** A thumbnail loads only when its frame enters view. If the transfer fails, keep the same frame and focus target. A short error chip would move the next message and could put a different action under the pointer. The original can still open when only its preview is missing.

**Thinking and recovery.** A reported thought adds a live Thinking line under the work clock. The text of a thought never enters a message. The server drops thought chunks from saved history, so a reopened chat needs another live signal to show that line. A stopped turn keeps the partial answer. Unfinished calls stop with it, including calls inside a child agent.

Failure notices wrap the explanation in place so the cause stays readable without hovering. Sign In takes me to the agent’s sign-in row. A forbidden request offers Switch Account alongside any eligible Retry. A usage limit offers Switch Account without a new send. These actions open settings for the agent of the affected chat. Retry sends the original complete prompt and its files under a new message ID. Only the last eligible answer offers it, and the click checks the turn ID again. An archive, a waiting message, a shortened prompt or an unanswered request prevents another send. Retrying a refused outgoing message remains a separate operation.

When the agent of a chat can’t be used, the message field says why: it is turned off, it isn’t installed on this machine, or somebody has to sign in. A click opens the page of that agent in Settings, where that changes, and afterwards the field is ready by itself. Retry stands only where asking again can help, such as after a broken connection. After a message to an agent that is missing, the answer says so too and offers Install.

**What the agent asked.** An answered question, and what somebody connected or allowed, stands under what the agent said before it. Opening it shows each question with its answer. It stays there after reopening the chat, and a goal stays over the message field.

**Lists.** Siblings share the width of their widest marker. A nested checklist starts in the parent’s text column. In very narrow panes, deeper levels stop moving right once only 24 points remain for the words. This keeps them readable instead of pushing them outside the pane.

**Plans and progress.** The proposed plan stays above the answer after the decision. It uses the same Markdown, selection and file links as a reply. The approval form keeps its preview only if the proposal is missing from the turn. Progress is a separate list above the composer. It shows the count and current step when folded. Opening it reveals the completed, current and pending steps. The list disappears when all steps are done. Swift remembers the disclosure while the session store is alive. Blood also restores it after restarting, so an open checklist stays available while a long task runs. Only the machine and chat IDs of open lists go into local preferences. A failed save restores the last choice.

**Reading by keyboard.** Page Up, Page Down and Space leave 60 points of the visible text in place so the composer cannot hide a line between pages. If less than 120 points fit, half a page stays visible. When the top edge falls between paragraphs, resizing keeps the next paragraph at the same height.

**Codevisor's own steps.** A workflow shows its description, and what it does right now while it runs. Its icon is that of the site, app or plugin that it uses, which comes from the machine of the chat. After a failure the title says why in a few words, and opening it gives the whole reason without the lines of the program. A success shows its result without empty parts, and its pictures, which open in the lightbox. Skills and the search for tools have titles of their own. Several of these in a row are “Used 3 integration tools”.

**What was set up first.** Above the first answer stands how long the worktree, the project's own script or the return of a sandbox took, such as “Set up worktree in 1m 4s” or “Started sandbox in 42s”. Its log comes from the machine when somebody opens the line. One that failed is orange and open, with the reason. A sandbox that is being prepared shows its steps and its log in place of the chat, a paused one offers Wake, and a restart is a line between the messages.

**iPhone builds.** Their cards show only while iOS Distribution is on. The Mac shows the app’s own icon, its version, and that the iPhone downloads it. After it has expired the card asks for a new build.

**Mentions.** Only the feed has them. In a chat neither the Swift app nor this one gives an @ a meaning.

**Forks and compaction.** A fork says which chat it came from. While the agent makes room the line of activity says “Compacting context”, and after the turn “Context compacted” stands over the answer. After reopening a chat it comes back with the steps of that turn. A picture that couldn't be made does the same.

Server-attributed task results, updates and messages from other agents stand in the middle between two rules, with the name and the logo of the agent, such as “Atlas finished”. Clicking one opens its words in a popover under it, where they can be selected: those of an agent as Markdown, those of a machine as they came. The name of a child or of the agent that started this chat comes from the matching chat and server, any other one from the event, and an unknown sender stays “Agent”. Several events that come together count as “and 3 more”. What a message quotes shows as a quotation. One that waits for a step of the agent says “Waiting on tool”. Pasted event markup in a message you write stays ordinary text.

## Scrolling beside today's app

Measured on January 2, 2027 with the released 0.1.121 and our client from main, in windows of the same size on one virtual Mac with 60 frames a second. Both had the same server with the same chat of 5,000 messages, whose answers each have code, a table and a picture. A program turned the wheel 60 times a second for 8 seconds, calmly and then six times as far with each turn, and a film of the screen shows which frames changed. Each number is from three runs, the apps in turns and freshly started, the fast part after the calm one. One fast run of ours lost its film and was repeated at the end.

|                                            | Today's app, calm | Ours, calm    | Today's app, fast | Ours, fast      |
| ------------------------------------------ | ----------------- | ------------- | ----------------- | --------------- |
| Frames a second                            | 34 to 37          | 57            | 24 to 33          | 57              |
| Frames without anything to read            | none              | none          | 21 to 39 %        | none            |
| Longest time without a new frame           | 67, 83, 233 ms    | 33, 33, 50 ms | 83 ms each time   | 33 ms each time |
| Work of the app, for a second of scrolling | 520 to 560 ms     | 260 to 270 ms | 1,030 to 1,170 ms | 350 to 410 ms   |
| Memory of the app at the end               | 274 to 279 MB     | 165 to 180 MB | 346 to 437 MB     | 195 to 210 MB   |

A window that moves with every frame reaches 56 frames a second in such a film, with 50 ms at most between two. So ours is as good as the film can tell.

**The calm frames of today's app don't say that it is late.** The turns of the wheel arrived unevenly. A bare scroll view of AppKit that only has words showed 32 to 35 frames a second with the same wheel, and 67 ms at most. Ours eases each turn over several frames and so moves in between. What holds without that are the empty frames, the work, the memory, and that two of the three fast runs of today's app fell well below the bare view.

These numbers can't show a real display, 120 frames a second, a trackpad, or a server that is far away.

## Left

- [x] (M) Read back through thousands of messages without using more memory. Going back through 5,000 took 93 MB more on Linux and now takes about 40, which is 8 KB a message. The Mac had 118 MB and isn’t measured again yet.
- [x] (M) See cached messages and attachments after restarting, even before my machine reconnects.
- [x] (S) Tell an empty chat from one still loading, and see when the machine goes offline while reading cached messages.
- [x] (S) Check the same failed-answer detail in an archived chat as in a live chat, with no Retry button.
- [x] (S) See the same subtly rounded Reset Tab button when a chat disappears.
- [x] (M) See why an unavailable agent cannot reply.
- [x] (S) Expand work in one view without changing another and reopen the tab without the old selection.
- [x] (M) Read quoted text in a message from another agent and see whether a queued message is waiting on a tool.
- [x] (S) Retry an answer that an event or another agent started without its words looking like mine.
- [x] (M) Recognize a machine that went offline before a preview loaded.
- [x] (L) Inspect pending edits and blocked or cancelled steps without losing my place.
- [x] (M) See image generation progress in the right place above the composer, cancel the request, understand failures and open the resulting image.
- [x] (M) Recognize the app, skill or site behind a step by its name and icon and follow a workflow through a failed step.
- [x] (S) Tell where the chat forked or earlier context was compacted.
- [x] (M) Read the goal, answer summary and setup requests in context after reopening a chat.
- [ ] (M) Use plugin cards and inline apps without leaving the answer. This waits for client-plugins.
- [x] (M) Follow sandbox startup and logs, wake a paused session and recognize a restart.
- [x] (M) See when a usage limit resets and cancel an automatic resume.
- [x] (L) With iOS Distribution enabled, see a build’s title and version on Mac, hand it to my iPhone and request another after expiry.

## Later

Neither the Swift app nor the servers have this, so the switch doesn't need it.

- (M) See earlier reasoning after reopening a chat when the provider shares it. Both apps show only the line “Thinking” while it lasts, and both servers leave the words out of the history.

## Parity check

In a chat with 5,000 items, scroll up to read an earlier message, start streaming, visit another workspace and come back. Compare the reading column before, during and after the stream. The same lines should occupy exactly the same pixels. Scroll to the bottom to see the new words.

Search ignores case and skips assistant worked narration while including final answer code. Start near the viewport, wrap both ways and preserve current match during streaming. Locate quotes across rows and whitespace changes. Restore above-bottom reading position after resizing with new messages.

Related Swift tests include [TranscriptFindEngine](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/TranscriptFindEngineTests.swift), [TranscriptFindResults](../../../packages/swift/TranscriptKit/Tests/TranscriptKitTests/TranscriptFindResultsTests.swift), [TranscriptRestoration](../../../apps/macos/Tests/Transcript/TranscriptRestorationTests.swift), [TranscriptQuoteLocator](../../../packages/swift/TranscriptKit/Tests/TranscriptKitTests/TranscriptQuoteLocatorTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Session` — [ChatScreen+Transcript.swift](../../../apps/macos/Codevisor/Features/Session/ChatScreen+Transcript.swift)
- `apps/macos/Codevisor/Features/Session/Transcript` — [NativeTranscriptView.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/NativeTranscriptView.swift), [VirtualizedTranscriptScrollView.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/VirtualizedTranscriptScrollView.swift), [VirtualizedTranscriptScrollView+Find.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/VirtualizedTranscriptScrollView+Find.swift), [VirtualizedTranscriptScrollView+QuoteReveal.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/VirtualizedTranscriptScrollView+QuoteReveal.swift), [VirtualizedTranscriptScrollView+MessageMenu.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/VirtualizedTranscriptScrollView+MessageMenu.swift), [VirtualizedTranscriptScrollView+Selection.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/VirtualizedTranscriptScrollView+Selection.swift), [AssistantTurnView.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/AssistantTurnView.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript` — [TranscriptFindEngine.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/TranscriptFindEngine.swift), [ToolCallRow.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/ToolCallRow.swift), [ToolGroupView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/ToolGroupView.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels` — [TranscriptDisclosureStore.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/TranscriptDisclosureStore.swift), [TranscriptDetailsLoader.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/TranscriptDetailsLoader.swift), [SessionModel+CachedHistory.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/SessionModel+CachedHistory.swift), [SessionHistoryPaging.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/SessionHistoryPaging.swift), [SessionModel+TranscriptStorage.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/SessionModel+TranscriptStorage.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/Events` — [TranscriptEventRow.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/Events/TranscriptEventRow.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Transcript.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Transcript.swift), [CodevisorServerClient+ToolIcons.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+ToolIcons.swift)

- Additional sources — [TranscriptFindResults.swift](../../../packages/swift/TranscriptKit/Sources/TranscriptKit/TranscriptFindResults.swift), [TranscriptQuoteLocator.swift](../../../packages/swift/TranscriptKit/Sources/TranscriptKit/TranscriptQuoteLocator.swift), [SessionScrollState.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionScrollState.swift), [IOSBuildCard.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/IOSBuildCard.swift), [IOSBuildHandoffCard.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/IOSBuildHandoffCard.swift), [CodevisorWorkflowDetailView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/CodevisorWorkflowDetailView.swift), [SessionController+TranscriptCache.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+TranscriptCache.swift)

[All areas](README.md)
