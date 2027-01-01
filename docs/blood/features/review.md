# Git changes and diff review

## Left

- [ ] (M) Open Changes from the workspace’s changes control and see it refresh as the checkout changes or an agent starts another turn.
- [ ] (M) Choose a base for Branch, search local and remote branches and retry after branches change. Tell loading, an empty branch list, no matches and a failed lookup apart.
- [ ] (M) Compare a real checkout against the selected branch, all uncommitted work, just staged or unstaged changes and the start of the last agent turn. Keep the right revision when switching scopes.
- [ ] (S) Choose another branch when the base disappears, switch to Uncommitted when there are no turns, and distinguish a non-Git folder from a failed or empty comparison.
- [ ] (M) Remember the comparison, base and viewed files per pane after reopening. Keep identical files marked, clear changed ones and forget removed paths.
- [ ] (M) Review long lines without losing horizontal position. Fold each file independently, reveal unchanged lines in steps and keep neighboring lines in place through refresh.
- [ ] (S) See the old path on a rename with edits. Count binary, oversized, empty, rename-only and unchanged-content files correctly in real comparisons, including truncated results.
- [ ] (M) See the correct pull request and base for this workspace when the branch or checkout changes. waits for client-inspector

## Compare

- Open Changes from New Tab or the workspace’s changes control. Review Options selects Branch (default), Uncommitted (staged and unstaged), Staged, Unstaged or Last Turn (since latest agent turn started). Choose a base, search local and remote branches, retry after refs change.
- Distinguish loading branches from empty, no matches and unavailable. Show loading changes, non-Git checkout, offline/error with Try Again, missing branch with Choose Branch and no agent turns with Show Uncommitted Changes. Tailor the empty result to the comparison.
- Expand or collapse files independently. Show added, deleted, renamed, changed lines, hidden context and Show next lines. Preserve line positions and horizontal scroll for long lines. Distinguish binary, too large, rename-only, empty creation/deletion and no content changes. Review is read-only. Mark as Viewed or Not Viewed. No dedicated default shortcut.

## State and service

Pane preferences keep comparison mode, base and viewed path-to-fingerprint mapping. Changed fingerprints invalidate viewed marks. Prune absent paths when updating marks. GET `/v1/fs/git/diff` with path, mode, optional base and revision, `/v1/fs/git/refs`, `/v1/fs/git/pull-request` and `/v1/workspaces/{id}/git?pullRequest=true`. Refresh current comparison as checkout or session changes. No separate diff socket.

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
