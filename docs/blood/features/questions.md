# Questions, approvals, setup cards and goals

## Respond

- Route each pending request by kind to an in-turn picker or transcript card. Keep focus and drafts per question ID. Show question count, descriptions, recommended option, single or multiple selection, Other with editor and free text. Keep earlier answers when paging. Require a valid answer before submission. Long lists scroll with highlight.
- ↑/↓ move highlight within bounds, ← back, → next, 1–9 choose a valid row, Space toggles, Return advances or submits. Focus Other for typing. Escape dismisses without an answer. Gate repeat input while submitting. Ignore replaced requests. Let the user return to an outstanding transcript question.
- Show Implement Plan or Request Changes with optional feedback. Preserve proposed plan text. Completed transcript cards expand and collapse answers. Distinguish answered, dismissed and no answer because agent advanced. A historical card cannot submit again.
- Setup requests can ask for computer use permission, Chrome connection or plugin setup. Show connected, missing, unavailable and declined. Offer Set Up, Not Now, Allow Computer Use, Open Extensions, Show Folder, Open Web Store or Connect as appropriate. Explain removal of a conflicting extension. Return outcome to the requesting turn.
- `/goal` arms the composer. Edit loads current goal and saves previous draft. Esc backs out. Show Active, Paused, Blocked, Usage limited, Budget limited or Complete. Pause, Resume, Edit or confirm Clear Goal. Disable while offline, reconnecting or updating. No extra global shortcut.

## State and service

Outstanding requests and goal belong to server session. Selection in progress is local to the request. Goal edit state survives in client composer drafts. POST `/v1/sessions/{id}/questions/{question}/answer`, `/mode` or `/goal`, DELETE `/plan-approval` to clear pending approval or DELETE `/goal`. Reconcile `session.output`, `session.updated`, `session.attention.updated` and errors via the session socket. Setup delegates to browser or plugin connection flows.

**Reconsider** Dismissing, declining and losing an obsolete question have different consequences. Show which occurred even if a card collapsed.

While the agent waits for an answer, the transcript keeps a static line above the card. The animated progress row announces “Working” to screen readers and keeps redrawing while someone reads a question.

The Linux picker keeps the 1–9 shortcuts at the trailing edge so people can still see how to toggle a selected answer. The checkmark records the selection independently of the highlighted row. Screen readers announce single choices as radio buttons and multiple choices as checkboxes.

## Parity check

Single choice advances after 250 ms unless Other, multi-select or last page. Preserve declared option order, append typed Other, discard its text on deselection and send plan feedback as a note. Plan and goal exclude each other. Bot chat offers neither. Restore goal draft after failed startup.

Related Swift tests include [QuestionDraft](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/QuestionDraftTests.swift), [SessionControllerPlanMode](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/SessionControllerPlanModeTests.swift), [SessionControllerGoalStart](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/SessionControllerGoalStartTests.swift).

## Left

- [ ] (M) Answer a live question without losing my message or moving its caret. Keep my choices, free text and focus with the right question when I change pages or return to the chat.
- [ ] (S) Read the full question, descriptions and recommended choice, see my page number and scroll long lists with the highlight. Match the Swift picker in light and dark.
- [ ] (S) Choose with 1–9 or Space, move with the arrows and advance or submit with Return. Advance after a quarter second only for a single choice before the last page.
- [ ] (S) Choose several answers and type Other, including numbers. Send choices in the listed order with my text last, forget it when I deselect Other and block incomplete answers.
- [ ] (M) Submit only once, recover my answer and the reason if it fails, and close the right card when another device answers or the agent replaces it. Check this across a reconnect.
- [ ] (S) Answer a free-text question without choosing an option. Keep a private answer masked and out of the transcript.
- [ ] (S) Dismiss with Escape without sending an answer. Return to a still-open question from its transcript entry.
- [ ] (M) Read the whole proposed plan and choose Implement Plan or Request Changes with optional feedback. Keep my note if changing mode, clearing approval or continuing fails.
- [ ] (S) Expand and collapse earlier answers and notes. Tell an answer from a dismissal or an agent moving on even when folded, and never submit an old answer again.
- [ ] (M) Start a goal with /goal, edit it and return to my previous message with Escape. Keep the goal text after a failed start and reject a blank objective.
- [ ] (M) Reopen a goal edit after quitting with both the objective and my earlier draft intact. This waits for client-feed.
- [ ] (S) See when a goal is active, paused, blocked, usage limited, budget limited or complete. Pause, resume, edit or confirm clearing it and see the result from another device.
- [ ] (S) Keep goal changes disabled offline, while reconnecting and during updates. Keep plan and goal modes mutually exclusive and hide both in bot chats.
- [ ] (M) Allow or decline Computer Use from the requesting turn, see which permissions are missing and return the actual result to the agent. This waits for client-control.
- [ ] (M) Connect Chrome from the question, open Extensions, the extension folder or the Web Store, and see how to remove a conflicting extension. Report connection, refusal or unavailability back to the turn. This waits for client-control.
- [ ] (L) Set up or connect a requested plugin, choose Not Now or see why it’s unavailable. Show an existing connection and send the outcome to the right turn. This waits for client-plugins.

## Swift references

- `apps/macos/Codevisor/Features/Questions` — [ComposerQuestionPicker.swift](../../../apps/macos/Codevisor/Features/Questions/ComposerQuestionPicker.swift), [QuestionPickerKeyHandler.swift](../../../apps/macos/Codevisor/Features/Questions/QuestionPickerKeyHandler.swift), [QuestionAnswerEditor.swift](../../../apps/macos/Codevisor/Features/Questions/QuestionAnswerEditor.swift), [TranscriptQuestionRow.swift](../../../apps/macos/Codevisor/Features/Questions/TranscriptQuestionRow.swift), [PluginSetupRow.swift](../../../apps/macos/Codevisor/Features/Questions/PluginSetupRow.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Session` — [QuestionDraft.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/QuestionDraft.swift), [SessionController+Questions.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+Questions.swift), [SessionController+Goals.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+Goals.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/Questions` — [TranscriptQuestionSummaryView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/Questions/TranscriptQuestionSummaryView.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript` — [GoalBannerView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/GoalBannerView.swift)
- `apps/macos/Codevisor/Features/Session/Transcript` — [SetupRequestRow.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/SetupRequestRow.swift), [ChromeSetupRequestRow.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/ChromeSetupRequestRow.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+SessionControls.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+SessionControls.swift)

- Additional sources — [CodevisorServerClient+Sessions.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Sessions.swift)

[All areas](README.md)
