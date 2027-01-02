# Projects, new chat and worktrees

## Choose where work happens

- File → New Project opens Add Project. Choose the machine first. Show recent folders with finding, empty, error and Try Again states. Choose Folder browses that host, including parents, hidden folders, direct path, home shortcut and New Folder. Report unreadable paths, files masquerading as folders, invalid relative paths, no subfolders and permission failures. Choose then Add or Cancel.
- Clone Repository accepts a repository URL and optional name. Check access, launch Git sign-in when needed, show code/copy and waiting state. Handle incomplete sign-in, invalid or inaccessible repository, duplicate target and disk full. Offer adding an existing folder. Keep progress while cloning in background. A clone that a full disk stopped leaves nothing behind and works again once there is space.
- ⌘N or New Chat from a heading seeds the machine/project. Search machines, sandbox profiles, projects and run locations. Distinguish loading from no matches, no project (scratch), project directory and a fresh worktree. Manage links open the corresponding settings. Preserve target through setup, first send and replacement of the draft pane.
- A project missing on this machine can require setup. Allow a ready CLI to bypass redundant confirmation. Support publishing before clone, retrying after Git sign-in and explaining unsupported hosts or a missing remote. Show source, remote and sign-in steps, empty-repository and paste-link paths, optional copying of environment files and progress. Keep credentials out of displayed logs. Surface failure before allowing a send to the wrong checkout.
- Settings → Projects groups related copies, shows repository and locations, offline/unavailable machines and a removed-project fallback. Search remote base branches, show Default, loading, unavailable, empty and Reload Branches. New worktrees use latest base commit. Remember the default run location. Distinguish Delete Project from Delete Project and Files and confirm destructive scope. No project-specific default chord.

## Saved state and transport

Server projects, per-machine location, base and run defaults, checkout/worktree IDs and session associations survive launch. Client navigation cache/outbox retain pending project changes. Search and sheet progress are transient. Offline copies remain listed with branch operations unavailable.

Under `/v1` use `/projects` list/create, `/projects/{id}` PATCH/DELETE, `/projects/scratch`, `/projects/recommendations`, `/fs/list`, `/fs/mkdir`, `/projects/clone-access`, `/projects/from-git?background=1` and `/projects/from-git/{id}`, `/git/auth/status`, `/git/auth/login` and its attempt ID. Project suffixes include `/setup-source`, `/remote`, `/env-files/read`, `/git/branches`, `/worktrees`, `/worktree-setups` and `/worktree-setups/{id}`. Follow `project.setup`, `project.created`, `worktree.setup`, `worktree.created` and `navigation.changed`. Recheck status after missed events.

**Reconsider** An ambiguous “Unavailable” can mean a deleted project, an offline location or absent branch. Preserve the cause and the user’s typed path on retry.

## Parity check

Remote browser keys include ⌘⇧N New Folder, ⌘⇧. hidden files, ⌘⇧G Go to Folder and ⌘↑ parent. A shared run-location choice wins across machines. Switching to No project resets worktree preference. Offer importing discovered harness sessions when adding a project.

Related Swift tests include [RemoteDirectoryBrowserModel](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/RemoteDirectoryBrowserModelTests.swift), [ProjectRunLocation](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/ProjectRunLocationTests.swift), [SessionControllerNoProject](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/SessionControllerNoProjectTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Projects` — [NewProjectSheet.swift](../../../apps/macos/Codevisor/Features/Projects/NewProjectSheet.swift), [RemoteDirectoryBrowserSheet.swift](../../../apps/macos/Codevisor/Features/Projects/RemoteDirectoryBrowserSheet.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels` — [RemoteDirectoryBrowserModel.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/RemoteDirectoryBrowserModel.swift), [RemoteDirectoryCreationModel.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/RemoteDirectoryCreationModel.swift), [ProjectCloner.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/ProjectCloner.swift), [GitSignInModel.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/GitSignInModel.swift), [ProjectGroup.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/ProjectGroup.swift), [ProjectMachineSetup.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/ProjectMachineSetup.swift), [ProjectBaseBranchModel.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/ViewModels/ProjectBaseBranchModel.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI` — [GitCloneSheet.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/GitCloneSheet.swift)
- `apps/macos/Codevisor/Features/Session/NewChat` — [ProjectSetupSheet.swift](../../../apps/macos/Codevisor/Features/Session/NewChat/ProjectSetupSheet.swift), [NewChatView.swift](../../../apps/macos/Codevisor/Features/Session/NewChat/NewChatView.swift), [NewChatView+RunPickers.swift](../../../apps/macos/Codevisor/Features/Session/NewChat/NewChatView+RunPickers.swift), [NewChatSendLanding.swift](../../../apps/macos/Codevisor/Features/Session/NewChat/NewChatSendLanding.swift), [NewChatPanePromoter.swift](../../../apps/macos/Codevisor/Features/Session/NewChat/NewChatPanePromoter.swift)
- `apps/macos/Codevisor/Features/Settings` — [ProjectSettingsDetailView.swift](../../../apps/macos/Codevisor/Features/Settings/ProjectSettingsDetailView.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [WorktreeCreator.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/WorktreeCreator.swift), [WorktreeSetupFollower.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/WorktreeSetupFollower.swift), [CodevisorServerClient+Projects.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Projects.swift), [CodevisorServerClient+ProjectSetup.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+ProjectSetup.swift), [CodevisorServerClient+ProjectRecommendations.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+ProjectRecommendations.swift), [CodevisorServerClient+ProjectWorktreeSettings.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+ProjectWorktreeSettings.swift)

- Additional sources — [SessionImporter.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/SessionImporter.swift)

[All areas](README.md)

## New Chat in Blood

The editor takes focus as soon as New Chat opens. Typing can begin while the machine is listing projects. If Return arrives first, the prompt waits for that lookup. A removed project leaves the words in the editor and asks for a new selection. Automatically picking the first project in this case could send the prompt to an unrelated checkout.

Option 1, 2 and 3 open the machine, project and run-location searches where those choices are available. Each menu centers on its control and marks the current value on the left. Search for “folder” to find Project directory. The project menu keeps Add Project and shows the host for remote copies so someone can distinguish setup from starting work in a local folder. The machine menu keeps offline and capacity details visible so the reason for a blocked start is available before typing. Choose with Return or close with Escape. No project means a scratch folder and hides the checkout choice. A machine switch matches a project by ID or by an unambiguous repository key. A similar name alone is insufficient.

Right-click a machine, sandbox profile, project or No project and choose Add to Favorites. Command-Shift-F toggles the highlighted row without changing the draft. Favorites appear first in the order they were added. The same shortcut or Remove from Favorites returns a row to its original group. Project and profile IDs are scoped to their machine so a rename keeps the favorite and a different project with the same name does not inherit it.

Each machine remembers its most recent project or No project. When the selected project has a linked Git checkout, the run location follows the draft to that checkout. Switching machines alone does not write a new default there. For a missing checkout, choose the run location before cloning. The choice applies when the matching copy arrives. A machine heading always starts with No project. A project heading passes its server ID, even when the editor already contains text.

The pending prompt uses the conversation transcript. When a connection drops during checkout, New Chat shows the prompt and waits for that machine. It repeats the same setup request or checks the existing worktree ID. Retrying session creation reuses both IDs. Edit Message cancels the pending retry. A refusal from the server still needs an explicit choice. A sandbox that starts its own agent receives the first prompt as part of that request, so opening the resulting chat must not send it again.

When Send needs a checkout on another machine, the message stays in the chat while setup runs. Edit Message returns to the draft. Choosing a different folder cancels the pending send so the message cannot go to that folder by accident. The clone form suggests a name until the first manual edit. A matching checkout can be reused. If an unrelated directory occupies the destination, the server chooses a numbered sibling and preserves the existing files.

In Add Project, Go to Folder keeps the columns and path visible during lookup and on error. Edit the path in place or press Escape to return to the same columns. New Folder keeps the name on failure for Edit or Try Again. Only the source host reads selected environment files. Setup shows structured progress instead of raw Git output, which can include credentials.

Add Project remembers the last machine across launches and asks again if it is unavailable. While refreshing, it shows the last suggestions for that machine without restoring a selection. Already added folders disappear. Only the machine choice is saved to disk.

Adding a project starts a background check for earlier chats from ready harnesses. The import offer stays above the editor so that discovery never interrupts typing. Only sessions in the selected folder qualify. The machine, harness and agent session ID identify an existing chat. Importing is optional. Retry first checks which chats arrived, skips them and reuses the pending chat ID for an unfinished write.

## Recovery in the Blood client

Return on a recent folder shows the full path before the final Add. This makes the keyboard choice explicit when several folders have the same name. An interrupted progress check keeps its clone ID so Check Progress can reconnect without requesting a second copy. Continue in Background leaves a status button in the window. Opening the finished project is explicit so it cannot change the destination of a different draft.

Changing a destination or a project default queues a local write immediately. The client can show the choice optimistically, but it waits for the latest durable write before sending preference changes. A failed write offers Try Again. A restart checks the project ID and repository key on a fresh machine listing before replaying a pending change.

After building the server, client and drive tool, run `node packages/blood/scripts/project-recovery.mjs` on Linux or macOS. It pauses a disposable server, kills the client without shutdown, restarts both and checks the recovered choice. It also forces a disk error and checks that retry releases the remote change.

The project list opens a group from the entire row. Each group has a Settings link, so Back returns to the list and Forward reopens that project. Type directly in the Base branch menu to filter remote branches. Default and Unavailable appear beside branch names. Escape returns to the picker. The same menu offers Reload Branches and a shortcut to change the default run location. Keeping the preference here as well as in New Chat lets someone change it without starting a draft. Branches come from every online Git checkout. Replies merge in checkout order, so the first nonempty listing supplies the default marker even if another machine responds first. A failed checkout leaves the other machines’ branches available. Reload Branches retries the lookup. The project list shows offline machines. A project detail marks only its own disconnected copies as offline, beside their paths. Base branch and run location changes reach a disconnected copy after it reconnects.

Adding a folder from Settings opens its details and leaves the New Chat draft alone. If a project disappears on the server, Back to Projects returns to the list. Click the repository address or a machine’s folder path to copy it, or focus it and press Return or the system Copy shortcut. A single action copies the full value even when its middle is hidden, avoiding a partial selection. The row shows a check mark and announces “Copied”. Search also matches the full value and its copy action. Offline labels stay out of the clipboard. URLs with user information, queries or fragments fall back to the public repository key.

Delete… asks once, as in Swift, with Delete Project and Delete Project and Files. The question names the folder on each machine, since files are what nobody gets back. If a folder changed or a machine went away while it was open, nothing is deleted and the page says why. A refusal restores just that copy, and Try Again asks anew for that machine. If one machine holds multiple copies, use its individual actions.

Storage in Settings → Projects lists online computers, excluding sandboxes. Selecting another disk asks for confirmation in that machine’s row so the other machines remain usable. Only a copy in progress can be cancelled. A failed operation first reloads the machine’s current storage state. It never repeats a move automatically.

For the Swift Projects reference, use `./b drive start --samples --all-online --size 900x872 --light` or `--dark`. Open Settings and choose Projects. All three demo machines are online in the Swift capture. Without the flag the demo server is offline, as in the disconnected sidebar example.

## Live checks

- [x] On macOS 26.6.2, Add Project showed [an ordinary folder beside one with a custom Finder icon](screens/project-finder.png) from a scratch server. A remote recommendation uses the system folder icon without looking up the path on this Mac.

- [x] In Settings → Projects on Mac, cancel the system folder chooser, reopen it and add a local Git folder. Its project page opened and the server stored it once.

With two disposable servers, New Chat lists a remote checkout, keeps its name visible offline, and offers setup after reconnecting. Setup cloned a local Git fixture into the other server without clearing the draft. Adding a checkout while searching kept the query. Deleting the selection and then adding a folder with the same name left Send disabled until the new ID was chosen.

With a disposable Git remote and the fake agent, choosing a base branch, advancing its remote tip, then starting a new worktree produced the latest files. Restarting reopened the same conversation and checkout. Choosing No project for the next message created a scratch session without a worktree and survived another restart. Both Linux appearances were exercised.

The machine, project and run location menus point back to their own controls. The glass draws one shadow at a fixed lift of 0.5 for every menu height. The Swift reference capture omits the shadow and dark edge drawn by the macOS window server. Compare these with a live popover. Eight points from the side and bottom, Linux measured 245 and 240 in light mode and 28 and 27 in dark mode. The live Mac measured 247 and 237, then 29 and 27. When there is no room below, the pointer moves to the bottom of the menu. In both appearances, a keyboard-only switch between two scratch machines, a project and a new worktree kept the typed message intact.

New Chat remembers the sandbox profile together with its machine and project. A missing profile keeps Send disabled until the profile returns or you choose another target. Choosing the host explicitly restores the project’s run location. Opening New Chat after a send keeps the selected model.

A sent chat leaves New Chat at once. It gets a page and a row of its own, and New Chat is empty for the next one, with the same model and project. Editing the message brings it back to New Chat, before what was written there since. The first message on a host waits for a durable local write before the client asks for a checkout or session. For each chat on its way, the private project checkpoint includes the prompt, file references, selected model and mode, and the IDs for recovery. A restart repeats the same setup and session requests. The first message uses the chat ID for delivery, so an interrupted request can be repeated safely. Once the chat opens, the checkpoint keeps tracking delivery separately from the next draft. A refusal goes to the open chat for correction. Sandbox launches use their own recovery path.

The recovery test also holds a real Git checkout open, kills the client without shutdown and checks that the original message reappears. After releasing Git, it checks for an answer, one checkout and one session with the saved IDs. Group by Project merges copies by repository and leaves out projects without a workspace, as Swift does. A first chat on a second scratch server kept the draft and produced its first visible answer in 2.10 s in light and 2.22 s in dark using a test agent.

The checkout page uses the first line as its title and keeps the conversation’s reading width and bottom editor. Type the next message during checkout. It belongs to the provisional chat ID, separate from the prompt being delivered. Return stays disabled until the chat opens. Expand the elapsed time for setup details. The project and branch come from the selected project and checkout events. Raw Git output can contain private remote URLs, so this panel reports the setup phase and a correction instead.

After a failed checkout or a refused chat the client waits for a decision, even after restart. Unlike the Swift failure picture, the page offers Try Again, Use Project Folder and Edit Message beside the error so recovery doesn’t require starting over. Leaving a failed checkout with a follow-up returns both messages to the editor for review. It never submits the combined text automatically.

With two local servers and a test agent, sending to a missing checkout kept the first message in the transcript throughout setup and opened one chat on the destination. On Linux, correcting an invalid link and retrying after Git access was restored both worked. Closing an interrupted clone keeps the job in the background. Dropping the connection during a real Git transfer and restoring it produced one clone request, nine status checks and one checkout.

On Linux, two disposable servers showed both machine names and the source sign-in instructions for an unsupported Git host in light and dark. For a project with no remote, paste the empty repository link and confirm publication. Git sign-in and device-code polling belong to the source during publication and to the destination during cloning. A trial with two scratch servers created the first commit and checked out the same commit and files on the destination. When a bare remote pointed its default branch at a different branch from the one published, Git downloaded the commit but left the working directory empty.

The set-up sheet has the symbol, title and row of buttons of the Swift app, and every step names the project and the machine. On two scratch servers a local Git server that wants a password stood in for the host, and a stand-in `gh` for its CLI. A clone asked for the sign-in, the code ran out and was asked for again, and the clone went on by itself after the approval. With Git signed in already nothing was asked. A project without a remote was published from one machine and cloned on the other with a sign-in on each, and the chosen `.env` came along. A publish that Git refuses for want of a name goes straight to the sign-in. Only a real host can show its own sign-in page.

Storage was tried with a disk image mounted beside the disk of a Linux scratch server. A move of 40,000 files was cancelled and left nothing on the other disk, was refused for lack of space, and then went through with the chats paused for a moment. While the page is open it looks every five seconds, as in Swift, so a disk that is pulled says so and comes back by itself. A disk that fills up or goes away during the copy is named in a sentence.

No Swift pictures exist of a removed project, an offline copy and the delete question, so those were compared with the Swift code. A removed project shows in the middle of the page. An offline copy says so in front of its path, where Swift says it beside the name. The project menu names the machine of a project that is elsewhere, which Swift doesn’t. The icons are the client’s own drawings.

## Left

- [x] (S) Match the folder and branch icons in the three menus to Swift.
- [x] (S) Compare the disconnected and removed states in both appearances.
- [ ] (M) Check that a prepared sandbox opens my chat once with the right project after a failed start or reconnect. waits for client-sandboxes
- [x] (M) Check a private clone through Git sign-in, copying the code, waiting, expiry and retry on the chosen machine.
- [x] (M) Set up from another machine with Git already signed in and after a sign-in retry.
- [x] (L) Publish and clone with separate Git sign-ins on the two machines.
- [x] (S) Compare the linked folder list and both deletion choices in light and dark.
- [x] (M) Check moving storage between disks, cancelling during copy, disconnecting a disk and retrying a failed move.
- [x] (S) Match the remaining Projects sidebar, toolbar, symbols and disk labels to the Swift pictures.
