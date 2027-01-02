# Git changes and diff review

## Left

Nothing that is known.

## Compare

- Open Changes from New Tab. The Swift app has no other way to it. Review Options selects Branch (default), Uncommitted (staged and unstaged), Staged, Unstaged or Last Turn (since latest agent turn started). Choose a base, search local and remote branches, retry after refs change.
- Distinguish loading branches from empty, no matches and unavailable. Show loading changes, non-Git checkout, offline/error with Try Again, missing branch with Choose Branch and no agent turns with Show Uncommitted Changes. Tailor the empty result to the comparison.
- Expand or collapse files independently. Show added, deleted, renamed, changed lines, hidden context and Show next lines. Preserve line positions and horizontal scroll for long lines. Distinguish binary, too large, rename-only, empty creation/deletion and no content changes. Review is read-only. Mark as Viewed or Not Viewed. No dedicated default shortcut.

## State and service

Pane preferences keep comparison mode, base and viewed path-to-fingerprint mapping. Changed fingerprints invalidate viewed marks. Prune absent paths when updating marks. GET `/v1/fs/git/diff` with path, mode, optional base and revision, `/v1/fs/git/refs`, `/v1/fs/git/pull-request` and `/v1/workspaces/{id}/git?pullRequest=true`. Refresh current comparison as checkout or session changes. No separate diff socket.

A branch is compared with the one that its project starts from, or with what the server takes for the default when the project names none. Only a base that somebody chose in the pane is kept with it, so the pane follows when the project gets another one. Info reads the branch and its pull request at once when the server tells of a new one, which watches the checkout every 30 seconds.

A review of 10,000 changed lines in 20 files scrolls at about a millisecond a frame.

**Reconsider** An unrenderable diff must still count as a changed file. Don’t let a binary or size placeholder resemble a clean comparison.

## Parity check

Mark a file viewed, refresh with the same path and changed fingerprint, then change comparison. Confirm the new content needs review and expansion of a large hidden gap preserves neighboring lines.

Related Swift tests include [ReviewPanePreferences](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/ReviewPanePreferencesTests.swift), [ReviewDiffSegment](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/ReviewDiffSegmentTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Panes` — [ReviewPane.swift](../../../apps/macos/Codevisor/Features/Panes/ReviewPane.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Review` — [ReviewPaneToolbar.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Review/ReviewPaneToolbar.swift), [ReviewPaneModel.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Review/ReviewPaneModel.swift), [ReviewPaneView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Review/ReviewPaneView.swift), [ReviewBranchSheet.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Review/ReviewBranchSheet.swift), [ReviewBaseAutocomplete.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Review/ReviewBaseAutocomplete.swift), [ReviewFileBody.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Review/ReviewFileBody.swift), [ReviewDiffSegment.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Review/ReviewDiffSegment.swift), [ReviewSurface.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Review/ReviewSurface.swift), [ServerGitDiffMode+Presentation.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Review/ServerGitDiffMode+Presentation.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Panes` — [ReviewPanePreferences.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Panes/ReviewPanePreferences.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+GitReview.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+GitReview.swift)

[All areas](README.md)
