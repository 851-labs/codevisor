# Composer, attachments and pickers

## Write and configure

- New workspace, side chat and connected chat use distinct drafts. Grow multiline input up to its scroll limit. Keep caret, selection, marked IME text, undo history and focus through state changes. Narrow layouts move accessories into a slim bar/menu. Show mode, model, usage ring, attach, submit or stop as applicable.
- Pick a harness and account, sign in or Manage Harnesses. Distinguish unavailable, loading harness, loading models, no models, search with no matches and required selection. Search grouped models and parameters, favorite models, choose Default or another option. Keep per-harness selections and per-model effort. Reconcile pending picks with server configuration. Retain mode when supported.
- At a word boundary with an empty selection, `/` searches commands and skills, `$` skills. Exact then prefix commands precede skills. Offer `/plan`, `/goal`, `/persistent` (restore previous effort when toggled off), `/compact` and `/fork` only for compatible capabilities. Exclude fork in side chats. Accept inserts the skill token or performs the action.
- Attach Photos or Files, paste, drop or quote selections. Show thumbnails, loading, upload, error, Retry Upload, remove and preview. Block submission while unfinished or failed. Preserve quote text and original reference through copy and paste. Send text, attachments or both. Editing a goal requires nonblank text.
- Distinguish a disabled empty send from submitting, connecting to agent/harness, updating, checking sandbox, full/unavailable sandbox and model selection. Keep drafts through failures. Hide composer for read-only history. Keep goal edit, question and queue edit controls separate.

## Keyboard

Return accepts a suggestion or submits, ⌘Return queues during work, ⇧Return or ⌥Return inserts a line break. Marked text gets confirmation first. Arrows move suggestions, Esc dismisses or backs out of goal/queue edit. At text edges recall previous/next user prompts, skipping empty and adjacent duplicates. Preserve the unsent entry. ⌘L adds selected text from supported surfaces.

## Relaunch and service

Client SQLite `composer-drafts` and `composer-pane-drafts` retain text, project/server, staged attachment references, harness configuration, mode, goal edit and previous text. `composer-defaults` v7 stores new-workspace choices by machine. Preserve newer payloads. `composer.favoriteModels` stores favorites. Popup highlight and upload progress are ephemeral.

GET `/v1/composer-skills`, file upload `/v1/files?name=…`, GET `/v1/files/{id}` including preview. Session `/v1/sessions/{id}/config`, `/mode`, `/goal`, `/fork`, `/context` and `/usage-limits`. Refresh on `session.updated`, `harness.lifecycle.updated`, `harness.auth.updated` and `session.updateGate.updated`. Delivery belongs to sessions.

**Reconsider** Return can perform a command when the user expects to send literal text. Keep the highlighted action and Escape route conspicuous.

## Swift references

- `apps/macos/Codevisor/Features/Composer` — [ComposerCard.swift](../../../apps/macos/Codevisor/Features/Composer/ComposerCard.swift), [ComposerSendAvailability.swift](../../../apps/macos/Codevisor/Features/Composer/ComposerSendAvailability.swift), [ChatInputEditor.swift](../../../apps/macos/Codevisor/Features/Composer/ChatInputEditor.swift), [SubmittingTextView.swift](../../../apps/macos/Codevisor/Features/Composer/SubmittingTextView.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Session` — [ComposerPromptHistory.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/ComposerPromptHistory.swift), [ComposerSlashToken.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/ComposerSlashToken.swift), [ComposerSlashItem.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/ComposerSlashItem.swift), [ComposerSkillCatalog.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/ComposerSkillCatalog.swift), [SessionController+ModelPicker.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+ModelPicker.swift), [SessionController+Configuration.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+Configuration.swift), [ComposerAttachments+Loading.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/ComposerAttachments+Loading.swift), [AttachmentUploads.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/AttachmentUploads.swift), [SessionController+Quotes.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+Quotes.swift)
- `apps/macos/Codevisor/Features/Composer/Views` — [ModelConfigMenu.swift](../../../apps/macos/Codevisor/Features/Composer/Views/ModelConfigMenu.swift), [ModelParameterMenu.swift](../../../apps/macos/Codevisor/Features/Composer/Views/ModelParameterMenu.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore` — [ComposerPersistedDraft.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ComposerPersistedDraft.swift), [ComposerDefaultsStore.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ComposerDefaultsStore.swift), [ComposerDraftStore.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ComposerDraftStore.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Files.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Files.swift), [CodevisorServerClient+Skills.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Skills.swift)

[All areas](README.md)
