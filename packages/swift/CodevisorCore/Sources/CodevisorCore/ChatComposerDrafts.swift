import Foundation

@MainActor
final class ChatComposerDrafts {
  struct Draft: Codable, Equatable, Sendable {
    var prompt: String
    var attachments: [ComposerPersistedAttachment]
    var isGoalComposerArmed: Bool
    var isGoalEditing: Bool
    var composerTextBeforeGoalEdit: String?

    @MainActor
    init?(_ controller: SessionController) {
      prompt = controller.composerPrompt.promptText
      attachments = controller.composerAttachments.compactMap { item in
        guard item.state != .loading, let file = item.fileURL,
          let path = controller.attachmentFiles.relativePath(of: file)
        else { return nil }
        return ComposerPersistedAttachment(
          id: item.id, name: item.name, mimeType: item.mimeType, kind: item.kind.rawValue, stagedPath: path)
      }
      isGoalComposerArmed = controller.isGoalComposerArmed
      isGoalEditing = controller.isGoalEditing
      composerTextBeforeGoalEdit = controller.composerTextBeforeGoalEdit
      if prompt.isEmpty, attachments.isEmpty, composerTextBeforeGoalEdit == nil { return nil }
    }

    @MainActor
    func restore(in controller: SessionController) {
      controller.restoreComposerPrompt(prompt)
      controller.isGoalComposerArmed = isGoalComposerArmed
      controller.isGoalEditing = isGoalEditing
      controller.composerTextBeforeGoalEdit = composerTextBeforeGoalEdit
      controller.attachments.restore(
        attachments.compactMap { item in
          guard let path = item.stagedPath, let file = controller.attachmentFiles.fileURL(forRelativePath: path)
          else { return nil }
          return ComposerAttachment(
            id: item.id, name: item.name, mimeType: item.mimeType, kind: Attachment.Kind(rawValue: item.kind) ?? .file,
            fileURL: file, state: .uploading)
        })
      controller.attachments.prepareRestoredFiles()
    }
  }

  private let store: any PersistenceStore
  private let owner = UUID()
  private nonisolated static let key = "composer-chat-drafts"
  private var drafts: [String: Draft]

  init(store: any PersistenceStore, drafts: [String: Draft]) {
    self.store = store
    self.drafts = drafts
  }

  nonisolated static func load(from store: any PersistenceStore) -> [String: Draft] {
    guard let data = store.loadData(forKey: key) else { return [:] }
    do {
      return try JSONDecoder().decode([String: Draft].self, from: data)
    } catch {
      handleCorruptPayload(store: store, key: key, data: data, error: error)
      return [:]
    }
  }

  var attachmentIDs: Set<UUID> {
    Set(drafts.values.flatMap { $0.attachments.map(\.id) })
  }

  subscript(session: ChatSession) -> Draft? {
    get { drafts[Self.key(for: session)] }
    set {
      let key = Self.key(for: session)
      guard drafts[key] != newValue else { return }
      drafts[key] = newValue
      persist(immediately: newValue == nil)
    }
  }

  private static func key(for session: ChatSession) -> String {
    "\(session.serverId)/\(session.id.uuidString.lowercased())"
  }

  private func persist(immediately: Bool) {
    let key = Self.key
    PersistenceEncoding.enqueueLatest(owner: owner, key: key, delay: immediately ? 0 : 0.2) { [drafts, store] in
      do {
        try store.saveData(PersistenceEncoding.encoder.encode(drafts), forKey: key)
      } catch {
        Log.persistence.error("Failed to save chat drafts: \(String(describing: error), privacy: .public)")
      }
    }
  }
}
