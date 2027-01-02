# Composer, attachments and pickers

## Write and configure

- New workspace, side chat and connected chat use distinct drafts. Grow multiline input up to its scroll limit. Keep caret, selection, marked IME text, undo history and focus through state changes. Narrow layouts move accessories into a slim bar/menu. Show mode, model, usage ring, attach, submit or stop as applicable.
- Pick a harness and account, sign in or Manage Harnesses. Distinguish unavailable, loading harness, loading models, no models, search with no matches and required selection. Search grouped models and parameters, favorite models, choose Default or another option. Keep per-harness selections and per-model effort. Reconcile pending picks with server configuration. Retain mode when supported.
- At a word boundary with an empty selection, `/` searches commands and skills, `$` skills. Exact then prefix commands precede skills. Offer `/plan`, `/goal`, `/persistent` (restore previous effort when toggled off), `/compact` and `/fork` only for compatible capabilities. Bot projects suppress slash commands. Compact requires a started session. Fork requires an existing idle agent session and excludes side chats. Accept inserts the skill token or performs the action.
- Attach Photos or Files, paste, drop or quote selections. Show thumbnails, loading, upload, error, Retry Upload, remove and preview. Block submission while unfinished or failed. Preserve quote text and original reference through copy and paste. Send text, attachments or both. Editing a goal requires nonblank text.
- Distinguish a disabled empty send from submitting, connecting to agent/harness, updating, checking sandbox, full/unavailable sandbox and model selection. Keep drafts through failures. Hide composer for read-only history. Keep goal edit, question and queue edit controls separate.

## Keyboard

The model button opens a searchable menu anchored to the button. Return, Up and Down open it from the keyboard. Escape leaves the draft and its selection intact. Manage Harnesses opens Settings. The button’s context menu keeps the account, refresh and extra parameters available.

Beside it one button shows all settings of the agent, such as “High · Fast”, and opens them in one menu. The usual speed goes without saying, and “Options” stands there when nothing else does. While a choice is on its way to the machine the controls stay as they are. If the machine refuses it, the one from before is back and the reason stands above the message until it is dismissed or another choice is made.

When an agent or an account changes on the machine, a new chat and the open ones read the list anew behind what shows. An open menu, the words in its search and the choice stay. A model that is gone stays chosen by name with a notice, and nothing is sent until another is picked. The server reads a list of models again after five minutes at the earliest.

Return accepts a suggestion or submits, ⌘Return queues during work, ⇧Return or ⌥Return inserts a line break. Marked text gets confirmation first. Arrows move suggestions, Esc dismisses or backs out of goal/queue edit. Tab accepts a highlighted suggestion, otherwise advances focus. ⇧Tab holds an active selection or moves focus back. At the first or last line use ↑/↓ to recall prompts. Start only with an empty, attachment-free composer outside goal editing. Skip events, external text resources, blanks and adjacent duplicates. Return to empty past the newest prompt. ⌘L adds selected text from supported surfaces.

The server may supply a text resource alongside even a short prompt. Up and Down include it when the text field’s full UTF-16 byte count matches the inline text. Swift skips all such entries, which can leave the history empty after reopening a chat. Partial and unknown previews stay out of history.

Send and Return check the same conditions. The tooltip and accessible help explain a blocked action, including a missing model in New Chat. New Chat gives the reason of the machine, the sandbox or the project itself, such as “Small is full” or why a machine is offline. When the machine is back, Send is too. A chat already using the agent’s default can keep it.

Queued messages sit above the editor in machine order. Select the text to edit it, Return to save or Escape to cancel. The original editor keeps its selection, undo stack, files and quotes. The draft database keeps that message even during a queue edit. The one being edited is highlighted, and choosing another takes that one up instead. Dragging or ⌥↑ and ⌥↓ moves a message. While it is held it follows the pointer over the others, which make room, and a long queue scrolls at its edge. Send Now takes it out of line, where the agent can take a message in the middle of a turn. Remove also ends an edit of it. The menu of a row has all of this. What another agent, an app or an event sent can be moved, sent and removed, but not edited. Up to 220 points of the queue show, and more scrolls. A question of the agent stands above the queue. When the machine refuses an edit, the queue keeps the words from before, and the new ones show as not delivered with the reason. While Stop is pending its button becomes a spinner.

On Linux, Return that completes a marked syllable leaves the message in the field. Press Return again to send. The composer checks for confirmation before accepting a suggestion or queueing a message. Other editors still receive the key.

While an input method is converting a selection, the draft keeps the original text. Cancelling leaves the selection where it was. Undo after confirmation restores both ends of the selection, including which end the caret was on. Redo puts the caret after the converted text.

## Relaunch and service

A chat draft belongs to its machine and chat ID. The editor reads it once before mounting. Closing and reopening a tab in the same window uses the latest edit, even before the profile worker writes it. The window sends changes to `client.drafts` after 200 ms without another edit, on a tab close, on a workspace switch or at quit. Accepting a message clears that draft immediately. The delivery service owns the accepted message and any retry.

New Chat restores the project and chosen model options before requesting the machine’s catalog. Side Chat uses the same adapter with its persistent pane ID. Only a confirmed handoff clears a workspace draft. In a long draft, the text scrolls up to the rim, leaving the last line and its caret visible above the controls.

A blank New Chat reads the Swift version 7 `composer-defaults` value. The last harness and account belong to the machine. Each model keeps its own effort. Only a choice in the picker writes defaults. Restoring a draft or refreshing the catalog leaves them alone. Unknown versions are left unchanged.

At startup the client imports each Swift archive once, including `composer-chat-drafts` for open chats. A newer draft wins. Clearing it later does not bring back the Swift copy. Offline machines keep their own slots. Staged files stay in place. Older attachment bytes are copied from DraftAttachments or the database. When bytes are missing, the composer keeps an unreadable attachment visible so sending cannot silently omit it.

Somebody who goes back to the Swift app finds the drafts there. At its very end the client writes all three Swift archives from its own drafts, with their files in `ComposerAttachments`, removes its own, and opens the imports again. So the next update brings back what was written in between. A new chat without a project can't be a Swift draft and waits here. This happens only on the way that Settings offers, because the other ways back run before anybody could write something.

Swift’s client SQLite `composer-drafts` and `composer-pane-drafts` retain text, project/server, staged attachment references, harness configuration, mode, goal edit and previous text. `composer-defaults` v7 stores new-workspace choices by machine. Preserve newer payloads. `composer.favoriteModels` stores favorites. Popup highlight and upload progress are ephemeral.

GET `/v1/composer-skills`, file upload `/v1/files?name=…`, GET `/v1/files/{id}` including preview. Session `/v1/sessions/{id}/config`, `/mode`, `/goal`, `/fork`, `/context` and `/usage-limits`. Refresh on `session.updated`, `harness.lifecycle.updated`, `harness.auth.updated` and `session.updateGate.updated`. Delivery belongs to sessions.

The command list floats eight points above the card so opening it leaves the caret in place. The selected row is blue. Each skill names its source on the right. Accessible help says whether Return runs an action or inserts a skill. Escape leaves the word in place. A skills refresh preserves the highlighted action when it moves, and releasing a click over a different result leaves the draft unchanged.

**Linux composer** The plus button opens file and photo choices. Model search opens above the editor so the results stay on screen near the bottom of a small window. Return and Escape put the caret back where the search started. Quoted sources have their own buttons above the typing area so a long quotation cannot push the caret out of view. A single quotation mark holds each position in the text and follows undo, redo and deletion. Copying that selection includes the original source and words.

## Parity check

Switching projects on one machine keeps uploads. Switching machines re-uploads staged files and ignores late old-host completions. Tried with two live machines: the files went up to the second by themselves, also while one was still on its way to the first. Revalidate carried model choices. An explicit pick wins. Restoring a draft must leave new-workspace defaults intact. Show a dismissible notice when a previously offered model disappears.

Related Swift tests include [ComposerAttachmentRetarget](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/ComposerAttachmentRetargetTests.swift), [ComposerMachineSelectionPersistence](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/ComposerMachineSelectionPersistenceTests.swift), [ComposerPromptHistory](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/ComposerPromptHistoryTests.swift).

In cards under 320 points wide, the three pickers share a separate row. This keeps them reachable with the mouse or Tab while Send and Stop are both present. The row stays put when typing begins so the caret stays in place. On Linux, a 294-point Side Chat restored both draft lines, model, effort and Plan mode after restart. A scratch turn reporting 600 of 1,000 tokens updated the ring without disturbing the next draft.

New Chat searches models across all available harnesses. The panel counts group headings and keeps its height when filtering so a search never shifts the draft. With the scratch server, Refresh Harnesses retained the chosen model, effort and mode. Escape from No results returned typing to the same draft. Switching harnesses and retrying an unavailable catalog have only been exercised in samples and tests.

Every start shows the models of the last time at once, in New Chat, in side chats and in open chats, also while a machine is still away. They can be used right away. When the machine has answered, the list is corrected behind the choice. A model that is gone says so, and so does a harness that is gone: nobody is moved to another one. Both apps keep the list in `client_values` under `harness-config-server-capabilities`, by machine and in the words of the server, so the first start after the switch shows what the Swift app saw last. New Bot still asks each time.

An agent that has been asked for its models and doesn’t answer is asked again after 2, 4, 8, 16 and 30 seconds. With models from an earlier time nobody hears of that. Without any, the place of the model says “Codex is slow to answer…”, and a message can be sent all the same. After the last time it says “Codex doesn’t answer”: an open chat offers Retry, and New Chat its list, with the other agents and Refresh Harnesses. The server says which agent didn’t answer with `inspectionFailed`. The check of who is signed in goes through the same program, so it is treated the same way: for the first 14 seconds the place of the model says Checking sign-in…, and then that the agent is slow. Until that check has ended nothing can be sent. Today’s server gives such a check up after 10 seconds and doesn’t repeat it, so the app asks for it. Nobody is told to sign in because an agent was slow.

While a machine still checks who is signed in, as after the first start, the place of the model says Checking sign-in…, in New Chat, in a side chat, in an open chat and in the settings of a bot. One can write meanwhile, and Send says what it waits for. Sign in to use a harness… comes only once the check has ended and nobody is signed in. The machine says when a check ends, and everybody who waits asks again by themselves. A draft also waits when only the harness of the last choice is still being checked, so nobody ends up with another one. Its menu has those that are ready, for whoever doesn’t want to wait. New Bot goes on with Checking availability… for as long.

In one Linux session I pasted a PNG, chose a text file in the desktop file chooser and dragged two images onto the card from GTK. Reopening kept the uploaded references. With the local PNG moved aside, Preview read the uploaded copy, then Escape returned to Message. Files can be dropped anywhere on a chat, a bot, a side chat and New Chat. While they are held over it, the pane shows “Drop to attach” in a dashed frame, as the Swift app does. In a split only the pane under the pointer takes them. Words that are dropped go into the text.

Return sent the four files to a scratch chat. During a streaming reply I replaced a selection, undid the replacement with its selection restored, redid it and inserted text in the middle. Ctrl+Return queued the exact edited message. Stop ended that answer and the next queued turn began with the new draft still focused.

The ring starts with the transcript’s context measurement. During a turn it follows the main agent’s usage updates, keeping the previous window size when only the count arrives. A context-only event skips transcript layout and leaves text selection and undo alone. The read at the end of a turn also covers agents that send no live measurements. Harness in the inspector reads the limits of the account and the context again whenever a turn of its chat begins or ends, and every two minutes meanwhile.

If a saved model is missing from a populated catalog, New Chat shows its name and asks for a replacement. Dismiss returns focus to the message without allowing a silent switch to the default. Keep the missing ID with the draft so a later catalog can restore it.

A copied quote carries the source item and text, even when two passages have identical words. After paste or reopening the draft, clicking the chip locates the original. Archived history presents the transcript without mounting the editor or its shortcuts. Unlike the Swift reference, the read-only transcript omits Retry because it would send a new prompt from an archived chat.

Tab and Shift-Tab keep the selection and its direction. Activating Send or Stop returns focus to Message, so typing can continue when the button disappears. Escape can stop a turn from elsewhere without moving focus. On Linux the accessibility tree exposes the controls, availability and context progress.

When an uploaded file has no local copy, changing machines keeps its original reference through a restart. The card says “On another machine” and blocks sending until you return to that machine or replace the file.

## Files of a message

They stand in a row over the words, as in the Swift app: pictures, videos and PDFs as squares of 96 points, and everything else as a chip with its name. The row scrolls sideways, and a new file comes into sight. A press opens the file. The cross at its corner takes it out, and so does Delete while it has the keyboard. A right click shows the rest.

Photos and films can be dropped straight from the Photos app, and keep their names and formats. A file goes up as soon as it is there, with a ring that fills. Taking it out stops that, and the next file starts at once. When one fails, a line under the row says why, which the Swift app only does in a tip, and a press on the file tries again. A video shows its first picture, which this computer makes, or else the machine as soon as it has the file. A PDF shows its first page once the machine has it.

## Input methods with a real keyboard

Windows and Linux had theirs: [WINDOWS.md](../../../packages/blood/docs/WINDOWS.md) and [linux-day.md](linux-day.md). On a Mac it takes a person, because a program can't press keys for an input method without changing the keyboard of whoever sits there. Without one, `./b drive do "compose に[ほん]" "commit 日本"` goes through the same door of the window.

Add Japanese – Romaji, Pinyin – Simplified, 2-Set Korean and ABC – Extended in System Settings → Keyboard → Input Sources. Start `./b server --fake-agent` and the client with it, so no account is used.

| Try                                                                                                  | What to check                                                                                                           |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Japanese: type `kyouhaiitenkidesu`, press Space, then → and Space again, Return, Return              | The part that Space changes is highlighted, and the list is under it. The first Return only confirms, the second sends. |
| Type `nihon` while the agent works, and press Escape until nothing is underlined. Press it once more | Only the last Escape stops the agent.                                                                                   |
| Type `nihon`, then click into earlier words. Again, then click another chat and come back            | What was underlined stays in the message as text, once.                                                                 |
| Type `nihon`, then choose ABC in the input menu of the menu bar                                      | The same. macOS ends the composition by itself here.                                                                    |
| Pinyin: write a sentence, select a word in it, type `zhongguo` and press 1. Then ⌘Z                  | 中国 replaces the word. One ⌘Z brings the word back, selected.                                                          |
| ABC – Extended: ⌥E, E. Then ⌥E, Escape. Then ⌥E, Return                                              | One é. Escape and Return send nothing and stop nothing while the accent waits.                                          |
| Korean: type `gksrmf`, then Return at once                                                           | 한글 is confirmed and sent once, with nothing lost or doubled.                                                          |
| Write `/` and go on in Japanese. Then ⌘Return in the middle of a word                                | The list of commands stays closed while something is underlined, and nothing is queued half-written.                    |
| Each of the first three in Search, in Find and in New Post                                           | The same there.                                                                                                         |

Write down the version of macOS, the input method and the first step that goes wrong.

## Left

- [ ] (S) Go through the steps below with a real keyboard on a Mac.
- [ ] (S) Check attachments, a remote chat and a side chat after updating the signed Mac app. Text in a chat and in a new chat came across, and back.
- [ ] (S) Install and update an agent once with an actual installer, and see that a provider’s refusal doesn’t suggest a retry. With made-up ones, messages wait for both, and for an update of Codevisor itself, and then go out by themselves.
- [ ] (M) Check the narrow controls with a busy agent and match the Swift card rim, shadow and spacing in both appearances. This waits for client-look.
- [ ] (S) Check spoken names, availability and progress with a screen reader.

## Later

- A button that calls an install off. The Swift app has none, no server can do it yet, and an installer that hangs ends after 10 minutes.

## Swift references

- `apps/macos/Codevisor/Features/Composer` — [ComposerCard.swift](../../../apps/macos/Codevisor/Features/Composer/ComposerCard.swift), [ComposerSendAvailability.swift](../../../apps/macos/Codevisor/Features/Composer/ComposerSendAvailability.swift), [ChatInputEditor.swift](../../../apps/macos/Codevisor/Features/Composer/ChatInputEditor.swift), [SubmittingTextView.swift](../../../apps/macos/Codevisor/Features/Composer/SubmittingTextView.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Session` — [ComposerPromptHistory.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/ComposerPromptHistory.swift), [ComposerSlashToken.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/ComposerSlashToken.swift), [ComposerSlashItem.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/ComposerSlashItem.swift), [ComposerSkillCatalog.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/ComposerSkillCatalog.swift), [SessionController+ModelPicker.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+ModelPicker.swift), [SessionController+Configuration.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+Configuration.swift), [ComposerAttachments+Loading.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/ComposerAttachments+Loading.swift), [AttachmentUploads.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/AttachmentUploads.swift), [SessionController+Quotes.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+Quotes.swift)
- `apps/macos/Codevisor/Features/Composer/Views` — [ModelConfigMenu.swift](../../../apps/macos/Codevisor/Features/Composer/Views/ModelConfigMenu.swift), [ModelParameterMenu.swift](../../../apps/macos/Codevisor/Features/Composer/Views/ModelParameterMenu.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore` — [ComposerPersistedDraft.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ComposerPersistedDraft.swift), [ComposerDefaultsStore.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ComposerDefaultsStore.swift), [ComposerDraftStore.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ComposerDraftStore.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Files.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Files.swift), [CodevisorServerClient+Skills.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Skills.swift)

- Additional sources — [SessionController+Skills.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+Skills.swift), [ComposerSkillCatalog.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/ComposerSkillCatalog.swift)

[All areas](README.md)
