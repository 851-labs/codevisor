import Foundation
import Testing
@testable import CodevisorCore

@MainActor
@Suite("ComposerDraftStore")
struct ComposerDraftStoreTests {
  @Test("Draft project restoration preserves real and placeholder targets")
  func restoresDraftProject() {
    let project = Project.fromFolder(
      URL(fileURLWithPath: "/srv/project"),
      serverId: "remote-b"
    )
    let savedProject = ComposerDraftStore.Draft(
      projectId: project.id,
      projectServerId: project.serverId
    )
    let savedPlaceholder = ComposerDraftStore.Draft(
      projectId: Project.runTargetPlaceholderID,
      projectServerId: "fresh-vnc"
    )

    #expect(savedProject.restoredProject(in: [project], defaultServerId: "local") == project)
    let placeholder = savedPlaceholder.restoredProject(in: [project], defaultServerId: "local")
    #expect(placeholder?.isRunTargetPlaceholder == true)
    #expect(placeholder?.serverId == "fresh-vnc")
    #expect(
      ComposerDraftStore.Draft(projectId: UUID()).restoredProject(
        in: [project],
        defaultServerId: "local"
      ) == nil
    )
  }

  @Test("A draft pointing at a scratch folder restores as No project")
  func scratchDraftRestoresAsNoProject() {
    var scratch = Project.fromFolder(URL(fileURLWithPath: "/tmp/workspaces/burrito"))
    scratch.isScratch = true
    let saved = ComposerDraftStore.Draft(projectId: scratch.id, projectServerId: "local")
    let restored = saved.restoredProject(in: [scratch], defaultServerId: "local")
    #expect(restored?.isRunTargetPlaceholder == true)
    #expect(restored?.serverId == "local")
  }

  @Test("A draft targeting another machine's project persists its server id")
  func crossMachineDraftPersists() {
    let store = InMemoryStore()
    let expected = ComposerDraftStore.Draft(
      projectId: UUID(),
      projectServerId: "remote-b",
      composerText: "send this to the studio machine"
    )
    ComposerDraftStore(store: store).saveDraft(expected, forServer: "local")
    let reloaded = ComposerDraftStore(store: store)
    #expect(reloaded.draft(forServer: "local") == expected)
    #expect(reloaded.draft(forServer: "local")?.projectServerId == "remote-b")
    let targeted = reloaded.draft(targetingServer: "remote-b")
    #expect(targeted?.slotServerId == "local")
    #expect(targeted?.draft == expected)
  }

  private struct StagingFolder {
    let files = ComposerAttachmentFileStore.temporary()

    func cleanUp() { try? FileManager.default.removeItem(at: files.root) }

    func stage(_ bytes: [UInt8], name: String, id: UUID = UUID()) throws -> ComposerDraftStore.DraftAttachment {
      .init(
        id: id,
        name: name,
        mimeType: "text/plain",
        kind: "file",
        fileURL: try files.stage(data: Data(bytes), id: id, name: name)
      )
    }
  }

  @Test("An existing chat recovers the local draft, quotes and files without changing harness or another chat")
  func chatDraftSurvivesControllerAndAppReplacement() throws {
    let store = InMemoryStore()
    let staging = StagingFolder()
    defer { staging.cleanUp() }
    let sessionID = UUID()
    let project = Project.fromFolder(URL(fileURLWithPath: "/fixture/project"), serverId: "local")
    func open(_ drafts: ComposerDraftStore, server: String = "local", id: UUID? = nil) -> SessionController {
      let controller = SessionController(
        project: project, configCache: ConfigOptionCache(store: store), attachmentFiles: staging.files)
      controller.configureExistingSession(
        ChatSession(
          id: id ?? sessionID, projectId: project.id, serverId: server, harnessId: "codex", agentSessionId: "agent",
          title: "Test", createdAt: Date(timeIntervalSince1970: 1)))
      controller.retainChatDraft(in: drafts)
      return controller
    }

    let drafts = ComposerDraftStore(store: store, attachmentFiles: staging.files)
    let first = open(drafts)
    #expect(first.canEvictTranscript)
    first.presentationClock.viewDidAppear()
    #expect(!first.canEvictTranscript)
    first.presentationClock.viewDidDisappear()
    first.composerPrompt = TranscriptQuotedPrompt(
      text: "Follow up \(TranscriptQuotedPrompt.quoteMarker)",
      quotes: [TranscriptQuote(text: "A quote", messageID: "answer", role: .assistant)])
    #expect(!first.canEvictTranscript)
    let file = try staging.stage([1, 2], name: "notes.txt")
    first.attachments.restore([
      ComposerAttachment(
        id: file.id, name: file.name, mimeType: file.mimeType, kind: .file, fileURL: file.fileURL,
        state: .uploading)
    ])
    #expect(open(drafts).composerText == first.composerText)
    open(drafts, server: "remote").composerText = "other"
    #expect(open(drafts, id: UUID()).composerText.isEmpty)

    let relaunched = ComposerDraftStore(store: store, attachmentFiles: staging.files)
    let restored = open(relaunched)
    #expect(restored.composerQuotes.first?.messageID == "answer")
    #expect(restored.composerPrompt.readableText == "Follow up “A quote”")
    #expect(restored.composerAttachments.first?.fileURL == file.fileURL)
    restored.composerText = ""
    restored.attachments.removeAttachment(id: file.id)
    let afterClear = ComposerDraftStore(store: store, attachmentFiles: staging.files)
    #expect(!open(afterClear).hasComposerDraft)
    #expect(open(afterClear, server: "remote").composerText == "other")
  }

  @Test("Pane drafts persist per pane, with staged attachment references, across instances")
  func paneDraftsPersist() throws {
    let store = InMemoryStore()
    let staging = StagingFolder()
    defer { staging.cleanUp() }
    let paneId = UUID()
    let expected = ComposerDraftStore.Draft(
      projectId: UUID(),
      composerText: "in-workspace unsent prompt",
      attachments: [try staging.stage([9, 8, 7], name: "log.txt")],
      selectedHarnessId: "claude-code",
      configByHarness: ["claude-code": ["model": "opus"]]
    )
    ComposerDraftStore(store: store, attachmentFiles: staging.files).savePaneDraft(expected, forPane: paneId)
    let reloaded = ComposerDraftStore(store: store, attachmentFiles: staging.files)
    #expect(reloaded.paneDraft(forPane: paneId) == expected)
    #expect(reloaded.paneDraft(forPane: UUID()) == nil)
    #expect(reloaded.draft(forServer: "local") == nil)
  }

  @Test("Clearing a promoted pane draft keeps the staged files its composer still holds")
  func clearPaneDraftKeepsStagedFiles() throws {
    let store = InMemoryStore()
    let staging = StagingFolder()
    defer { staging.cleanUp() }
    let paneId = UUID()
    let attachment = try staging.stage([1], name: "a.txt")
    let drafts = ComposerDraftStore(store: store, attachmentFiles: staging.files)
    drafts.savePaneDraft(.init(projectId: UUID(), attachments: [attachment]), forPane: paneId)

    drafts.clearPaneDraft(forPane: paneId)
    PersistenceEncoding.drain()

    #expect(ComposerDraftStore(store: store, attachmentFiles: staging.files).paneDraft(forPane: paneId) == nil)
    #expect(FileManager.default.fileExists(atPath: attachment.fileURL.path))
  }

  @Test("Drafts from before staging move their attachment blobs into staged files")
  func legacyAttachmentBlobMigrates() throws {
    let staging = StagingFolder()
    defer { staging.cleanUp() }
    let attachmentId = UUID()
    let blobKey = "composer-draft-attachment-\(attachmentId.uuidString.lowercased())"
    let metadata = """
      {
        "machines": {
          "local": {
            "projectId": "\(UUID().uuidString)",
            "composerText": "legacy draft",
            "attachments": [
              {"id": "\(attachmentId.uuidString)", "name": "notes.txt", "mimeType": "text/plain", "kind": "file"}
            ],
            "configByHarness": {},
            "isGoalComposerArmed": false,
            "isGoalEditing": false
          }
        }
      }
      """
    let store = InMemoryStore(storage: [
      "composer-drafts": Data(metadata.utf8),
      blobKey: Data("notes".utf8),
    ])

    let drafts = ComposerDraftStore(store: store, attachmentFiles: staging.files)
    PersistenceEncoding.drain()

    let migrated = try #require(drafts.draft(forServer: "local")?.attachments.first)
    #expect(migrated.id == attachmentId)
    #expect(try Data(contentsOf: migrated.fileURL) == Data("notes".utf8))
    #expect(store.loadData(forKey: blobKey) == nil)
    let reopened = ComposerDraftStore(store: store, attachmentFiles: staging.files)
    #expect(reopened.draft(forServer: "local")?.attachments == [migrated])
  }

  @Test("The launch sweep deletes staged files that no draft references")
  func launchSweepKeepsOnlyDraftedFiles() throws {
    let store = InMemoryStore()
    let staging = StagingFolder()
    defer { staging.cleanUp() }
    let drafted = try staging.stage([1], name: "drafted.txt")
    let orphan = try staging.stage([2], name: "orphan.txt")
    ComposerDraftStore(store: store, attachmentFiles: staging.files)
      .saveDraft(.init(projectId: UUID(), attachments: [drafted]), forServer: "local")

    let relaunched = ComposerDraftStore(store: store, attachmentFiles: staging.files)
    relaunched.removeUnreferencedAttachmentFiles()
    PersistenceEncoding.drain()

    #expect(FileManager.default.fileExists(atPath: drafted.fileURL.path))
    #expect(!FileManager.default.fileExists(atPath: orphan.fileURL.path))
  }

  @Test("Persists the complete unsent draft across instances")
  func persistsCompleteDraft() throws {
    let store = InMemoryStore()
    let staging = StagingFolder()
    defer { staging.cleanUp() }
    let projectId = UUID()
    let expected = ComposerDraftStore.Draft(
      projectId: projectId,
      composerText: "unsent prompt",
      attachments: [try staging.stage([1, 2, 3], name: "diagram.png")],
      selectedHarnessId: "codex",
      configByHarness: [
        "codex": ["model": "gpt-5.5", "thought_level": "high"]
      ],
      modeId: "plan",
      isGoalComposerArmed: true,
      isGoalEditing: true,
      composerTextBeforeGoalEdit: "ordinary draft",
      selectionWasAutomaticallyCarried: true
    )

    ComposerDraftStore(store: store, attachmentFiles: staging.files).saveDraft(expected, forServer: "local")

    #expect(ComposerDraftStore(store: store, attachmentFiles: staging.files).draft(forServer: "local") == expected)
  }

  @Test("Drafts from before immediate defaults persistence request one compatibility backfill")
  func legacyDraftRequestsDefaultsBackfill() throws {
    let projectId = UUID()
    let metadata = """
      {
        "machines": {
          "machine-b": {
            "projectId": "\(projectId.uuidString)",
            "composerText": "legacy draft",
            "attachments": [],
            "selectedHarnessId": "codex",
            "configByHarness": {"codex": {"model": "gpt-5.6-sol"}},
            "isGoalComposerArmed": false,
            "isGoalEditing": false
          }
        }
      }
      """
    let store = InMemoryStore(storage: [
      "composer-drafts": try #require(metadata.data(using: .utf8))
    ])

    let draft = try #require(ComposerDraftStore(store: store).draft(forServer: "machine-b"))

    #expect(!draft.usesImmediateDefaultsPersistence)
  }

  @Test("Keeps machines isolated")
  func machineIsolation() {
    let store = InMemoryStore()
    let drafts = ComposerDraftStore(store: store)
    let local = ComposerDraftStore.Draft(projectId: UUID(), composerText: "local")
    let remote = ComposerDraftStore.Draft(projectId: UUID(), composerText: "remote")

    drafts.saveDraft(local, forServer: "local")
    drafts.saveDraft(remote, forServer: "remote-a")

    let reopened = ComposerDraftStore(store: store)
    #expect(reopened.draft(forServer: "local") == local)
    #expect(reopened.draft(forServer: "remote-a") == remote)
  }

  @Test("Corrupted metadata opens empty")
  func corruptedMetadata() {
    let store = InMemoryStore(storage: ["composer-drafts": Data("nope".utf8)])
    #expect(ComposerDraftStore(store: store).draft(forServer: "local") == nil)
  }
}
