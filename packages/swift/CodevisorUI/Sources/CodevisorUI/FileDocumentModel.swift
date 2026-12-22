import CodevisorCore
import Foundation
import Observation

@MainActor @Observable
public final class FileDocumentModel {
  public let path: String
  public private(set) var text = ""
  public private(set) var snapshot: ServerFileDocument?
  public private(set) var isDirty = false
  public private(set) var conflict: ServerFileDocument?
  public private(set) var isLoading = false
  public private(set) var isSaving = false
  public private(set) var isMissing = false
  public private(set) var error: String?
  public private(set) var draftError: String?
  @ObservationIgnored private let read: @Sendable () async throws -> ServerFileDocument
  @ObservationIgnored private let write: @Sendable (String, String) async throws -> ServerFileDocument
  @ObservationIgnored private let create: @Sendable (String) async throws -> ServerFileDocument
  @ObservationIgnored private let draftURL: URL?
  @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void
  @ObservationIgnored private var draftTask: Task<Void, Never>?
  @ObservationIgnored private var autosaveTask: Task<Void, Never>?
  @ObservationIgnored private var textRevision: UInt64 = 0
  @ObservationIgnored private var draftLoad: Task<Void, Never>?
  @ObservationIgnored private var draftWriteGeneration: UInt64 = 0

  static let drafts = CoalescingWorkQueue(label: "com.codevisor.file-drafts")
  static let deletionGrace = Duration.seconds(1)

  public var isEditable: Bool { snapshot?.writable == true }
  public var isMarkdown: Bool { MarkdownDocumentPath.isMarkdown(name) }
  public var isHTML: Bool { FileDocumentLocation.isHTML(name) }
  var modelFormat: FileModelFormat? { FileModelFormat(name: name) }
  public var hasPreview: Bool {
    guard let snapshot else { return modelFormat == nil && FileDocumentLocation.hasPreview(name) }
    return snapshot.content != nil && FileDocumentLocation.hasPreview(name)
  }
  public var name: String { FileDocumentLocation.name(path) }

  struct Draft: Codable, Sendable {
    let text: String
    let base: ServerFileDocument
  }

  init(
    path: String, draftURL: URL? = nil,
    sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
    read: @escaping @Sendable () async throws -> ServerFileDocument,
    write: @escaping @Sendable (String, String) async throws -> ServerFileDocument,
    create: @escaping @Sendable (String) async throws -> ServerFileDocument = { _ in
      throw CodevisorServerClientError.invalidResponse
    }
  ) {
    self.path = path; self.draftURL = draftURL; self.read = read; self.write = write; self.create = create
    self.sleep = sleep
    if let draftURL {
      draftLoad = Task { [weak self] in
        let draft = await Self.drafts.perform { Self.readDraft(at: draftURL) }
        self?.restore(draft)
      }
    }
  }

  deinit {
    draftTask?.cancel()
    autosaveTask?.cancel()
    draftLoad?.cancel()
  }

  private func restore(_ draft: Draft?) {
    draftLoad = nil
    guard let draft, snapshot == nil, textRevision == 0 else { return }
    snapshot = draft.base
    setText(draft.text)
  }

  private func setText(_ value: String) {
    text = value
    textRevision &+= 1
    updateDirtiness()
  }

  private func setSnapshot(_ value: ServerFileDocument) {
    snapshot = value
    updateDirtiness()
  }

  private func updateDirtiness() {
    let base = snapshot?.content ?? ""
    isDirty = text.utf8.count != base.utf8.count || text != base
  }

  @discardableResult public func refresh() async -> Bool {
    guard !isLoading, !isSaving else { return false }
    isLoading = true
    defer { isLoading = false }
    if let draftLoad { await draftLoad.value }
    let originalVersion = snapshot?.version
    do {
      let latest = try await readAllowingQuickRecreate()
      try Task.checkCancellation()
      guard !isSaving, snapshot?.version == originalVersion else { return true }
      isMissing = false
      if let previous = snapshot, isDirty, latest.version != previous.version {
        if latest.content == text {
          setSnapshot(latest); conflict = nil; persistDraft()
        } else {
          conflict = latest
        }
      } else if !isDirty || snapshot == nil {
        snapshot = latest
        setText(latest.content ?? "")
        conflict = nil
        persistDraft()
      } else {
        setSnapshot(latest)
      }
      if !isDirty { error = nil }
      if autosaveTask == nil { scheduleAutosave() }
      return true
    } catch {
      record(readFailure: error)
      return false
    }
  }

  private func readAllowingQuickRecreate() async throws -> ServerFileDocument {
    do {
      return try await read()
    } catch let error where isNotFound(error) && snapshot != nil && !isMissing {
      try await sleep(Self.deletionGrace)
      return try await read()
    }
  }

  private func record(readFailure error: any Error) {
    if isTaskCancellation(error) { return }
    if isNotFound(error) {
      isMissing = true
      self.error = nil
    } else {
      self.error = serverErrorMessage(error)
    }
  }

  private func isNotFound(_ error: any Error) -> Bool { serverErrorCode(error) == "not_found" }

  public func edit(_ value: String) {
    setText(value)
    scheduleAutosave()
    guard draftURL != nil else { return }
    draftTask?.cancel()
    draftTask = Task { [weak self, sleep] in
      do { try await sleep(.milliseconds(300)); try Task.checkCancellation() } catch { return }
      self?.persistDraft()
    }
  }

  private func scheduleAutosave() {
    autosaveTask?.cancel()
    autosaveTask = nil
    guard isDirty, isEditable, conflict == nil, !isSaving else { return }
    autosaveTask = Task { [weak self, sleep] in
      do { try await sleep(.milliseconds(500)); try Task.checkCancellation() } catch { return }
      guard let self else { return }
      self.autosaveTask = nil
      await self.save()
    }
  }

  public func adopt(_ previous: FileDocumentModel) {
    guard snapshot == nil, let base = previous.snapshot else { return }

    snapshot = ServerFileDocument(
      path: path, content: base.content, version: base.version, size: base.size, writable: base.writable,
      reason: base.reason)
    setText(previous.text)
  }

  public func cancelAutosave() {
    autosaveTask?.cancel()
    autosaveTask = nil
  }

  public func flushAutosave() {
    persistDraft()
    autosaveTask?.cancel()
    autosaveTask = nil
    Task { await save() }
  }

  public func retry() async {
    persistDraft()
    await refresh()
    await save()
  }

  public func save() async {
    autosaveTask?.cancel()
    autosaveTask = nil
    guard !isSaving, isDirty, isEditable, conflict == nil, !isMissing else { return }
    isSaving = true
    defer { isSaving = false }
    while isDirty, isEditable, conflict == nil, let snapshot {
      let submitted = text
      persistDraft()
      do {
        let saved = try await write(submitted, snapshot.version)
        setSnapshot(saved)
        self.error = nil
        persistDraft()
      } catch let error where isNotFound(error) {
        isMissing = true
        persistDraft()
        return
      } catch {
        self.error = "Couldn’t save changes: \(serverErrorMessage(error))"
        if serverErrorCode(error) == "file_conflict" {
          self.conflict = try? await read()
        }
        persistDraft()
        return
      }
    }
  }

  public func recreate() async {
    guard isMissing, !isSaving else { return }
    isSaving = true
    defer { isSaving = false }
    do {
      let created = try await create(text)
      isMissing = false
      error = nil
      setSnapshot(created)
      persistDraft()
    } catch {
      self.error = "Couldn’t restore the file: \(serverErrorMessage(error))"
    }
  }

  public func keepEdits() {
    guard let conflict else { return }
    setSnapshot(conflict); self.conflict = nil; error = nil; persistDraft()
    flushAutosave()
  }

  public func useDiskVersion() {
    guard let conflict else { return }
    snapshot = conflict; setText(conflict.content ?? ""); self.conflict = nil; error = nil
    autosaveTask?.cancel()
    autosaveTask = nil
    persistDraft()
  }

  public func persistDraft() {
    draftTask?.cancel()
    guard let draftURL, let snapshot else { return }
    draftWriteGeneration &+= 1
    let generation = draftWriteGeneration
    let draft = isDirty ? Draft(text: text, base: snapshot) : nil
    Self.drafts.enqueue(key: draftURL.path) { [weak self] in
      let succeeded = Self.writeDraft(draft, to: draftURL)
      Task { @MainActor in self?.finishDraftWrite(generation: generation, succeeded: succeeded) }
    }
  }

  private func finishDraftWrite(generation: UInt64, succeeded: Bool) {
    guard generation == draftWriteGeneration else { return }
    draftError =
      succeeded ? nil : "Couldn’t back up your edits on this device. Keep this file open until autosave finishes."
  }

  nonisolated private static func readDraft(at url: URL) -> Draft? {
    guard let data = try? Data(contentsOf: url) else { return nil }
    return try? JSONDecoder().decode(Draft.self, from: data)
  }

  nonisolated private static func writeDraft(_ draft: Draft?, to url: URL) -> Bool {
    do {
      if let draft {
        try FileManager.default.createDirectory(
          at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(draft).write(to: url, options: .atomic)
      } else if FileManager.default.fileExists(atPath: url.path) {
        try FileManager.default.removeItem(at: url)
      }
      return true
    } catch {
      return false
    }
  }
}
