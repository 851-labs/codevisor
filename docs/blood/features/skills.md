# Skills library and remote import

## Manage reusable instructions

- Settings → Skills. Handle initial load, failure with retry, offline, no skills and a long list. Add Manually collects name, description and instructions. Edit loads SKILL.md and allows full multiline changes. Validate structure, show invalid content, saving or creating, close on success. Cancel without changing saved copy.
- Add from URL → enter source → Find Skills. Show finding, no skills at source, error, available names/descriptions and Already added. Exclude existing entries from bulk selection. Select All, Deselect All, individual toggles, return to source and import the selected count. Prevent another submission during import.
- Confirm Remove Skill affects every device. Composer’s session catalog can differ from installed library. Merge Built-in, Project, Personal, Plugin and Codevisor sources. Native names win case-insensitive collisions and the harness supplies the invocation prefix. Skip invalid or reserved legacy entries. Refresh after configuration changes. Use `/` or `$` in composer. No dedicated settings shortcut.

### Blood settings

Add from URL accepts a repository folder on the server machine as well as a web address. A local folder must be a Git checkout. A folder picker for arbitrary directories would need to distinguish the computer running the client from the one hosting the library. Swift has no such picker.

The edit sheet has a visible “Edit Skill” heading so the dialog has a name for assistive technology. After a rejected save, the field keeps the current draft and Save submits the corrected text. The shared editor still differs from Swift in its font and field background.

## Persistence and service

Server library and `codevisor-skills` sync namespace persist content by directory. Candidate selection and editor buffer are temporary. GET/POST `/v1/skills`, GET/PUT/DELETE `/v1/skills/{directory}`, POST `/v1/skills/discover-remote`, `/v1/skills/import-remote`, `/v1/sync/skills/reconcile`, GET `/v1/composer-skills`. Observe `sync.changed` and session skill updates.

**Reconsider** An installed skill absent from one agent’s choices looks lost. Surface the current machine and harness scope.

## Parity check

Compare a new draft, live chat and placeholder project on an older server. Keep session scope through fallback. Reopen the picker after importing a skill and after removing it on another machine.

Related Swift tests include [ServerComposerSkill](../../../packages/swift/CodevisorClient/Tests/CodevisorClientTests/ServerComposerSkillTests.swift), [SessionControllerSkills](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/SessionControllerSkillsTests.swift), [SkillsWireModel](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/SkillsWireModelTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Settings` — [SkillsSettingsView.swift](../../../apps/macos/Codevisor/Features/Settings/SkillsSettingsView.swift)
- `apps/macos/Codevisor/Features/Settings/Views` — [SkillCreateSheet.swift](../../../apps/macos/Codevisor/Features/Settings/Views/SkillCreateSheet.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI` — [SkillEditorSheet.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/SkillEditorSheet.swift), [SkillListModel.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/SkillListModel.swift), [SkillListSection.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/SkillListSection.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Session` — [ComposerSkillCatalog.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/ComposerSkillCatalog.swift), [SessionController+Skills.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Session/SessionController+Skills.swift)
- `packages/swift/CodevisorCore/Sources/CodevisorCore/Services` — [ConfigSync.swift](../../../packages/swift/CodevisorCore/Sources/CodevisorCore/Services/ConfigSync.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Skills.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Skills.swift)

[All areas](README.md)

## Blood settings

The library uses the local machine, as in Swift. The description grows to three lines. Both document editors use the kit’s monospaced text. The whole-file sheet announces its name without a duplicate heading. Going back from import results or correcting a failed search puts the keyboard in Source. A failed save leaves the editor open with the draft intact. Import keeps the selected directories on failure and excludes installed entries even after Select All. The library explains why an agent’s picker may have different choices.

A possible addition beyond Swift is a folder picker that imports ordinary directories containing SKILL.md. Today the server treats a local path as a Git source. Plain folders would need a separate local import path that preserves supporting files and skips links outside the chosen directory.

When a sync arrives during a list read, the client discards that reply and reads once more. The last list stays usable while it refreshes. An editor takes priority and cancelling it lets the list catch up. A failed read offers Try Again for that skill.

The list in a chat asks for the shared skills each time it opens, as in Swift, and shows those from before until the answer is there. What the agent itself announces during a chat takes the place of what its harness had when the chat was opened.

Skills of every source stand in one order by name. The agent says what stands before a name, and until it does that's `/`. The shared skills are asked for with the project and the chat, so that a plugin that is off for a project offers nothing there. An older server that can't answer that lends its whole library, without files that can't be read and without its own guides. One that has neither is asked once each time the list opens.

Linux checks used a 36-skill scratch library, an additional HTTP client adding and removing skills, a malformed file and a server restart. The editor stayed open across an external removal and retry reopened the requested file after reconnection.

## Left

- [x] See the closed book and circled action icons from Swift in the library.
- [x] Pick skills with the right invocation prefix in drafts and live chats, combining built-in, project, personal, plugin and shared skills without invalid entries or duplicate names.
- [x] See the library and chat picker refresh after changes to an agent or after adding or removing a skill on another machine.
- [x] See a removal arrive on a second machine.
- [x] Keep the current chat’s skill choices on an older server or in a placeholder project.
