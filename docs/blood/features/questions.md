# Questions, approvals, setup cards and goals

## Respond

- Route each pending request by kind to an in-turn picker or transcript card. Keep focus and drafts per question ID. Show question count, descriptions, recommended option, single or multiple selection, Other with editor and free text. Keep earlier answers when paging. Require a valid answer before submission. Long lists scroll with highlight.
- ↑/↓ move highlight within bounds, ← back, → next, 1–9 choose a valid row, Space toggles, Return advances or submits. Focus Other for typing. Escape dismisses without an answer. Gate repeat input while submitting. Ignore replaced requests. Let the user return to an outstanding transcript question.
- Show Implement Plan or Request Changes with optional feedback. Preserve proposed plan text. Completed transcript cards expand and collapse answers. Distinguish answered, dismissed and no answer because agent advanced. A historical card cannot submit again.
- Computer Use and Chrome requests offer Set Up and Not Now. Return the outcome to the requesting turn. Offer Allow Computer Use, Open Extensions, Show Folder, Open Web Store or Connect as appropriate. Explain removal of a conflicting extension.
- Plugin cards offer Connect. Closing setup leaves the offer in the chat. Show Unavailable when there is no plugin to open and Connected when the server confirms setup.
- `/goal` arms the composer. Edit loads current goal and saves previous draft. Esc backs out. Show Active, Paused, Blocked, Usage limited, Budget limited or Complete. Pause, Resume, Edit or confirm Clear Goal. Disable while offline, reconnecting or updating. No extra global shortcut.

## State and service

Outstanding requests and goal belong to server session. Selection in progress is local to the request. Goal edit state survives in client composer drafts. POST `/v1/sessions/{id}/questions/{question}/answer`, `/mode` or `/goal`, DELETE `/plan-approval` to clear pending approval or DELETE `/goal`. Reconcile `session.output`, `session.updated`, `session.attention.updated` and errors via the session socket. Setup delegates to browser or plugin connection flows.

**Reconsider** Dismissing, declining and losing an obsolete question have different consequences. Show which occurred even if a card collapsed.

While the agent waits for an answer, the transcript keeps a static line above the card. The animated progress row announces “Working” to screen readers and keeps redrawing while someone reads a question.

The Linux picker keeps the 1–9 shortcuts at the trailing edge so people can still see how to toggle a selected answer. The checkmark records the selection independently of the highlighted row. Screen readers announce single choices as radio buttons and multiple choices as checkboxes.

The picker follows the last visible turn, with the working time above it. When scrolling back or when other controls need the space, the picker stays above the editor so the active question remains reachable. The transcript keeps the answer once the picker closes.

## Parity check

Single choice advances after 250 ms unless Other, multi-select or last page. Preserve declared option order, append typed Other, discard its text on deselection and send plan feedback as a note. Plan and goal exclude each other. Bot chat offers neither. Restore goal draft after failed startup.

Space and the number keys choose a row. Moving the highlight before the timer fires keeps the page open. Return on the last page takes you back to the first missing answer and retains the rest. In a text answer, number keys type digits. Return in the list accepts the highlighted single choice. Next, Submit and Return in a text field confirm the checked answer, so moving the highlight cannot redirect feedback to another option.

Related Swift tests include [QuestionDraft](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/QuestionDraftTests.swift), [SessionControllerPlanMode](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/SessionControllerPlanModeTests.swift), [SessionControllerGoalStart](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/SessionControllerGoalStartTests.swift).

The plan card replaces an empty message field. If the person is typing, editing a queued message or composing marked text, the card stays above that editor until the decision. Keeping the same editor mounted protects the selection and undo history. Request Changes opens the feedback field and keeps Plan mode. Implement Plan switches to Agent. When the proposal is already in the transcript the card shows only the decision.

While editing a goal, the draft saves the objective and its caret alongside the earlier message and both ends of its selection. After reopening, Escape restores that selection in its original direction. Submitting the objective returns the saved draft to the message, even if the person closes the app without typing another character.

The question, context and options share one scrolling area so long text wraps without pushing the answer field or buttons off the card. Arrow and number keys bring the highlighted choice into view. The Recommended hint is for display only. The agent gets its original label.

## Linux verification

With a real scratch server and the test harness, a two-page answer kept both the original choice and typed text after visiting New Chat and returning. The answer field took focus when the first choice advanced. The separate message survived. Pressing Return twice while the server delayed a refusal sent one answer and no message. The refusal kept both pages and the reason through a socket reconnect. Retrying sent one more answer. A second client answering a later question during a disconnect closed the matching picker without sending the local text.

Private input showed bullets. Return sent the answer through the secure field. Opening its Answered entry revealed the question alone. Escape on a later question showed Dismissed. A pending question remained available after restarting. Earlier replies stayed read-only.

On Linux, using the scratch server and test agent, refusing the approval kept the plan note in the picker. Refusing the mode switch after clearing approval kept the note through the next session update. Retry sent one mode change and one prompt without clearing approval again. A refused follow-up remained available under Try Again without disturbing a newer message.

Starting a goal with `/goal` and retrying after a refusal preserved a newer message. Pause, resume, editing and confirming Clear Goal worked. A second client changed the same goal to paused, blocked, usage limited, budget limited and complete. Each change appeared in the open window.

After relaunch, opening the pending transcript entry returned focus to the same question. The text went into its answer, leaving the unsent message alone. Earlier answers expanded under their own question titles. Escape produced a dismissal. A private entry contributes no expandable details.

Starting or resuming a goal waits for confirmation that the harness left plan mode. This happens on submission so cancelling an edit leaves the previous mode alone. Refusing the mode change sent no goal. Retry changed mode and then sent the objective once. Offline, reconnect and update guards are covered by tests. Bot conversations use a separate composer without the model commands.

## Setup in a turn

A Computer Use or Chrome request with a transcript entry offers Set Up and Not Now there. Only the matching chat, machine and pending request can open its sheet or decline. A request without an entry still opens its sheet when the chat becomes visible. Completed and declined entries no longer offer actions.

On Linux, a test agent and the scratch server’s automation broker exercised both sheets, Escape, declining directly from the turn and reloading the resulting history. The broker returned false for Computer Use and dismissed for Chrome. The Chrome prompt was simulated on a machine without Chrome. The client showed the missing browser and Check Again. A second scratch server emitted plugin requests and connection changes. The matching card changed to Connected and stayed connected on reload. A missing catalog entry showed an error in Settings.

With Google Chrome installed, the request came from the real gateway of a chat. Set Up, then Open Web Store started Chrome, which asked for Google’s terms. Nobody accepted them, so the extension wasn’t added. Not Now gave the waiting agent `dismissed`, and the turn said “Chrome not connected”.

### Plugin requests

Swift’s [PluginSetupCard](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/PluginSetupCard.swift) offers Connect without a Not Now button. Closing the [setup sheet](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/PluginSetupHost.swift) leaves the card available. The Blood client opens the same setup flow in Settings. Closing it sends no answer.

Both servers immediately return `requested` and tell the agent to end its turn. Once the plugin is ready, the server sends `plugin.setup_finished` to the requesting chat and updates that card to Connected by setup ID. This can happen after another turn starts. The client never submits a question answer for a plugin offer.

On Linux, [the scratch run](https://github.com/851-labs/codevisor/pull/3290) opened Connect from an answer, installed the sample plugin, enabled it and added an account from Settings. The original card showed Connected and OpenCode received the completion. The connected card survived a reload.

## Left

- [x] (M) Find a half-written answer again after a restart, a crash or an update, on the same page. A secret one is never stored.
- [ ] (S) Grant Accessibility and Screen Recording from the requesting chat on a Mac and see the agent continue. (waits for client-control on a Mac)
- [ ] (M) Finish connecting Chrome through Extensions, the extension folder or the Web Store. Remove a conflicting copy and see the requesting turn change to connected. (Chrome asks for the terms of Google at its first start, so a person has to go on from there)

## Swift references

- `apps/macos/Codevisor/Features/Questions` — [ComposerQuestionPicker.swift](../../../apps/macos/Codevisor/Features/Questions/ComposerQuestionPicker.swift), [QuestionPickerKeyHandler.swift](../../../apps/macos/Codevisor/Features/Questions/QuestionPickerKeyHandler.swift), [QuestionAnswerEditor.swift](../../../apps/macos/Codevisor/Features/Questions/QuestionAnswerEditor.swift), [TranscriptQuestionRow.swift](../../../apps/macos/Codevisor/Features/Questions/TranscriptQuestionRow.swift), [PluginSetupRow.swift](../../../apps/macos/Codevisor/Features/Questions/PluginSetupRow.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Session` — [QuestionDraft.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/QuestionDraft.swift), [SessionController+Questions.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+Questions.swift), [SessionController+Goals.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+Goals.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/Questions` — [TranscriptQuestionSummaryView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/Questions/TranscriptQuestionSummaryView.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript` — [GoalBannerView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/GoalBannerView.swift)
- `apps/macos/Codevisor/Features/Session/Transcript` — [SetupRequestRow.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/SetupRequestRow.swift), [ChromeSetupRequestRow.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/ChromeSetupRequestRow.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+SessionControls.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+SessionControls.swift)

- Additional sources — [CodevisorServerClient+Sessions.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Sessions.swift)

[All areas](README.md)
