# Transcript, find, selection and rich output

## Read and navigate

- Show an empty chat, cached history while connecting, mounted conversation, earlier-history loader, reconnecting or syncing, removed chat with Reset Tab, unavailable agent or read-only archive. Page from newest backwards (initial 8, older 16). Merge pages by identity with live edits. Keep the visible anchor when prepending, resizing, loading images or collapsing output.
- Follow the bottom during streaming only while following. Allow reading above it, Scroll to bottom, selection across virtual rows and large text, keyboard ↑/↓, Home/End and Page Up/Down. Preserve positions across workspace changes. Keep hover, selection, links and text measurement correct during live markdown updates.
- Edit → Find in Chat (⌘F), ⌘G/⌘⇧G or Return/⇧Return move between hits, Esc closes. Show no results, current highlight and scroll matches into view. Copy selected text, copy message from eligible user, pending or bot bubbles. Add to Chat (⌘L) creates quotes. Selecting a quote reveals and highlights its source or reports Original message not found.

## Row inventory

- Render author, user text and attachments, quoted prompts, pending send and queue states. Stream assistant prose, headings, nested lists, tables, links, code with language highlighting and copy, inline media and file references. Keep very wide code readable. File rows handle loading, missing, offline, preview and Open. Image generation has progress, cancel, failed and result. Builds may expire or require iPhone.
- Thinking, Working, elapsed Worked for, compacted context and earlier steps have distinct disclosure behavior. Expand a turn, implementation, earlier history, grouped calls or individual call independently. Fetch input/output details lazily. Show truncated start, Show full/less, no output, exit status, diff preparation, running, blocked, success, failure and cancellation. Preserve nested tool relationships and child agent navigation.
- Show plans, goals, answer summaries, setup and plugin cards, inline apps, sandbox starting/logs, paused/Wake, authentication and quota notices. Surface job and background-task completion/failure, restart, plugin events, answer delivery, bot creation, thread messages and limit reset without treating these as user prompts.

## Storage and service

Server history plus local client transcript and attachment caches survive restart. Disclosure flags live per presentation, search and selection are transient. GET `/v1/sessions/{id}/transcript?before=…&limit=…`, item `/{item}/details` and `/{item}/body` for large content. Session `events/socket` supplies `session.output`, `session.updated`, errors and attention. GET `/v1/files/{id}`, `/v1/tool-icons/site`, `/v1/tool-icons/app` and `/v1/tool-icons/mcp/{id}`.

**Reconsider** Missing quoted originals and unloaded originals can feel identical. Preserve a path to load older content before declaring the target lost.

## Swift references

- `apps/macos/Codevisor/Features/Session` — [ChatScreen+Transcript.swift](../../../apps/macos/Codevisor/Features/Session/ChatScreen+Transcript.swift)
- `apps/macos/Codevisor/Features/Session/Transcript` — [NativeTranscriptView.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/NativeTranscriptView.swift), [VirtualizedTranscriptScrollView.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/VirtualizedTranscriptScrollView.swift), [VirtualizedTranscriptScrollView+Find.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/VirtualizedTranscriptScrollView+Find.swift), [VirtualizedTranscriptScrollView+QuoteReveal.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/VirtualizedTranscriptScrollView+QuoteReveal.swift), [VirtualizedTranscriptScrollView+MessageMenu.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/VirtualizedTranscriptScrollView+MessageMenu.swift), [VirtualizedTranscriptScrollView+Selection.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/VirtualizedTranscriptScrollView+Selection.swift), [AssistantTurnView.swift](../../../apps/macos/Codevisor/Features/Session/Transcript/AssistantTurnView.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript` — [TranscriptFindEngine.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/TranscriptFindEngine.swift), [ToolCallRow.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/ToolCallRow.swift), [ToolGroupView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/ToolGroupView.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels` — [TranscriptDisclosureStore.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/TranscriptDisclosureStore.swift), [TranscriptDetailsLoader.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/TranscriptDetailsLoader.swift), [SessionModel+CachedHistory.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/SessionModel+CachedHistory.swift), [SessionHistoryPaging.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/SessionHistoryPaging.swift), [SessionModel+TranscriptStorage.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/SessionModel+TranscriptStorage.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/Events` — [TranscriptEventRow.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/Events/TranscriptEventRow.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Transcript.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Transcript.swift), [CodevisorServerClient+ToolIcons.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+ToolIcons.swift)

[All areas](README.md)
