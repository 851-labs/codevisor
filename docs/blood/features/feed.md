# Feed, posts and replies

## Read and respond

- `featureFlags.feed` defaults off. When enabled enter from sidebar, load connected machines, merge copies by post identity, resolve people and group replies. Preserve unread badge, New divider and New posts above while reading away from the top. Mark seen as read. Page 20 at a time, catch up for up to 10 pages. Handle No Posts Yet, partial machines, waiting posts, failed loads and Try Again.
- Open thread, see parent and replies, Back to Feed. Handle a deleted parent while open. Like/Unlike, Copy Text, Reply, Delete Post where permitted. Confirm deletion across machines including replies. Surface failed likes/deletes and the case where every holder is offline.
- New Post or Reply accepts text or media. Trim for a 280 Unicode-scalar limit. Show remaining/over count. Editor grows to 12 lines. Add Photo or Video, paste, preview, remove and retry up to four. Reject other file types and respect upload limit. Empty, over-limit or posting disables Post. Cancel or close without publishing.
- Type @ for people suggestions, prefix matches first. ↑/↓ wrap, Tab or Return accepts, Esc hides suggestions. No global posting chord. Preserve selected identities, pending upload target and retry identity. Explain when no machine can post. Keep failed content editable. Show newest after success.

## State and wire

Server machines own posts, likes, deletion and files. Client syncs `feed.lastSeen`. Composer and media staging are temporary. GET `/v1/feed`, `/v1/feed/people`, `/v1/feed/posts/{id}`, POST `/v1/feed/posts`, DELETE `/v1/feed/posts/{id}`, PUT `/like` on a post with the desired liked state, upload/read `/v1/files`. Refresh on `feed.changed` and machine reconnect. Resolve media against available copies.

**Reconsider** A scalar counter charges some visible characters multiple units. Retain server validation while explaining why a seemingly short post cannot send.

## Parity check

Read one thread while other posts arrive. Keep its reply attribution, leave other threads unread and hold the divider steady away from the top. A refused draft remains editable.

Related Swift tests include [FeedDraft](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/Feed/FeedDraftTests.swift), [FeedUnread](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/Feed/FeedUnreadTests.swift), [FeedThread](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/Feed/FeedThreadTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Feed` — [FeedPage.swift](../../../apps/macos/Codevisor/Features/Feed/FeedPage.swift), [SidebarFeedRow.swift](../../../apps/macos/Codevisor/Features/Feed/SidebarFeedRow.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Feed` — [FeedModel.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Feed/FeedModel.swift), [FeedDraft.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Feed/FeedDraft.swift), [FeedTimeline.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Feed/FeedTimeline.swift), [FeedPaging.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Feed/FeedPaging.swift), [FeedReadState.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Feed/FeedReadState.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Feed` — [FeedComposer.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Feed/FeedComposer.swift), [FeedMediaIntake.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Feed/FeedMediaIntake.swift), [FeedPostMenu.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Feed/FeedPostMenu.swift), [FeedThreadView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Feed/FeedThreadView.swift), [FeedMediaStore.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Feed/FeedMediaStore.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Feed.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Feed.swift)

[All areas](README.md)
