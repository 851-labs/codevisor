# Session delivery, steering and queue

## Left

Tried with a real server and an agent that only pretends. Starting a new chat is in [projects](projects.md).

- [ ] (S) Hold a whole conversation with the real Codex and the real Claude Code, with a tool, a stop and a message in the middle of an answer.
- [ ] (M) Quit right after sending, or lose power, and find the message sent or still waiting at the next start. Waits for client-settings.
- [ ] (L) See the messages that wait for their turn in a list above the message field, with who wrote each one and how many files it has.
- [ ] (M) Click a waiting message to edit it, save it with Return and get my old draft back with Escape. Keep my text when the agent took the message in the meantime.
- [ ] (M) Drag waiting messages into another order, send one now or delete it.
- [ ] (M) See that a message sent in the middle of the work waits for a tool, and send it now or delete it from its menu.
- [ ] (S) See a small bar under a message that takes longer than a second to arrive.
- [ ] (S) See that the agent is stopping, between my click and its end.
- [ ] (M) See why an answer ended, with the button that helps: Retry, Sign In, Switch Account or Restart.
- [ ] (M) Send the message of an interrupted answer again, with its files.
- [ ] (M) Read when my usage limit resets and that the chat goes on by itself then, or choose Don’t Resume.
- [ ] (M) Hear that an answer takes longer than expected, after the app has asked the machine whether the agent still works.
- [ ] (M) See a chat at once after a restart, before its machine answers.
- [ ] (M) Read an archived chat, and the chat that a fork came from, without a way to write in it.
- [ ] (S) Keep a chat unread that I marked as unread while its machine was away.
- [ ] (S) Have a chat count as read when I look at it in a window of its own, and when I quit before its machine heard of it.

## From draft to delivered turn

- Start from a local draft or open the existing session. Resolve scratch directory, remote project setup, sandbox and worktree before first turn. Show setup stages, promote the placeholder to chat, attach the selected harness and apply mode and configuration. On setup failure distinguish returning to New Chat from preserving a failed session for Retry.
- Insert the outgoing bubble immediately. Match local IDs to accepted messages, including after reconnect. Keep Sending, Waiting to queue, queued, awaiting agent step, delivered and Not Delivered distinct. Never duplicate the bubble on an event arriving before the response. Keep failed sends available for Try Again or Delete.
- Return during work steers a capable agent. ⌘Return requests queueing. Without steering support a queueable message goes to queue. Show ordered previews. Drag to reorder, Edit in composer, Return saves, Esc cancels without altering the original, Delete removes, Send Now promotes. Handle a queue item leaving while editing, stale list responses, withdrawn steering and promotion into history. Hide an empty queue.
- Stop cancels an active turn and shows Stopping. Reconcile a stalled or quiet turn against the server before declaring failure. Distinguish lost transport, missing session, harness sign-in, blocked on input, app update, rate limit, stopped and agent error. Offer Retry, Sign In, Switch Account or Restart where appropriate. Limit notices show reset, pending automatic resume, resuming, failed or disabled. Don’t Resume cancels pending resumption.
- Fork continues in a new chat when supported. Keep parent references and archived history read-only. Read state advances to the seen sequence. Mark Unread survives a delayed update. Keep active streams alive away from the current workspace.

## Storage and wire

Server owns session, turns, queue, usage, read position and auto-resume. Local drafts, navigation outbox and transcript cache survive restart. Restore long histories by page. Reconcile transient optimistic and stopping state on open.

Under `/v1/sessions` list/create, PATCH/DELETE `/{id}`, POST `/{id}/open`, `/prompt`, `/cancel`, `/fork`, `/read`, `/unread`, DELETE `/auto-resume`. GET `/queue`, PATCH `/queue` for order, PATCH/DELETE `/queue/{item}`, POST `/queue/{item}/send-now`. Follow `/{id}/events/socket` with cursor. Process `session.output`, `session.updated`, `session.error`, `session.authRequired`, `session.attention.updated`, `session.queue.updated`, `session.autoResume.updated`, `session.updateGate.updated`, `bot.message` and synchronization. Preserve finalized patches.

**Reconsider** Silent fallback from steering to queue changes when an instruction takes effect. Name the delivery mode before sending.

## Parity check

The response may precede acknowledgment. The first-send UI can open before a scratch folder exists. The unreachable-send cutoff is 30 seconds. Canceling, saving or locally deleting an edited item restores the previous text and attachments. If the queued item has disappeared by save time, submit the edit as a new queued prompt.

Related Swift tests include [SessionControllerFirstSend](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/SessionControllerFirstSendTests.swift), [SessionControllerQueueEditing](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/SessionControllerQueueEditingTests.swift), [SessionModelEventApplication](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/SessionModelEventApplicationTests.swift).

## Swift references

- `packages/swift/CodevisorCore/Sources/CodevisorCore/Session` — [SessionController+Sending.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+Sending.swift), [SessionController+Steering.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+Steering.swift), [SessionController+SendQueue.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+SendQueue.swift), [SessionController+QueueEditing.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+QueueEditing.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels` — [SessionModel+Prompting.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/SessionModel+Prompting.swift), [SessionModel+Delivery.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/SessionModel+Delivery.swift), [SessionModel+EventApplication.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/SessionModel+EventApplication.swift), [SessionModel+Streaming.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/SessionModel+Streaming.swift), [SessionPromptQueue.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/SessionPromptQueue.swift), [SessionStalledTurnWatch.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/SessionStalledTurnWatch.swift), [SessionTurnStop.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/SessionTurnStop.swift), [SessionConnectionRecovery.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/SessionConnectionRecovery.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [ServerSessionEventDecoder.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/ServerSessionEventDecoder.swift), [CodevisorServerClient+Sessions.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Sessions.swift), [CodevisorServerClient+Prompts.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Prompts.swift), [CodevisorServerClient+PromptQueue.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+PromptQueue.swift), [CodevisorServerClient+SessionControls.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+SessionControls.swift)

- Additional sources — [QueuedPromptEdit.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/QueuedPromptEdit.swift), [UnreachableSend.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/UnreachableSend.swift)

[All areas](README.md)
