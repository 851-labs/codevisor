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

## Swift references

- `apps/macos/Codevisor/Features/Questions` — [ComposerQuestionPicker.swift](../../../apps/macos/Codevisor/Features/Questions/ComposerQuestionPicker.swift), [QuestionPickerKeyHandler.swift](../../../apps/macos/Codevisor/Features/Questions/QuestionPickerKeyHandler.swift), [QuestionAnswerEditor.swift](../../../apps/macos/Codevisor/Features/Questions/QuestionAnswerEditor.swift), [TranscriptQuestionRow.swift](../../../apps/macos/Codevisor/Features/Questions/TranscriptQuestionRow.swift), [PluginSetupRow.swift](../../../apps/macos/Codevisor/Features/Questions/PluginSetupRow.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Session` — [QuestionDraft.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/QuestionDraft.swift), [SessionController+Questions.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+Questions.swift), [SessionController+Goals.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+Goals.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/Questions` — [TranscriptQuestionSummaryView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/Questions/TranscriptQuestionSummaryView.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript` — [GoalBannerView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/GoalBannerView.swift)
- `apps/macos/Codevisor/Features/Session/Transcript` — [SetupRequestRow.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/SetupRequestRow.swift), [ChromeSetupRequestRow.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/ChromeSetupRequestRow.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+SessionControls.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+SessionControls.swift)

- Additional sources — [CodevisorServerClient+Sessions.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Sessions.swift)

[All areas](README.md)
