import Observation
import CodevisorTestSupport
import ACPKit
import Foundation

@testable import CodevisorCore

struct FakeWorkspaceSnapshot: Sendable {
  var workspaces: [ServerWorkspace]
  var panes: [ServerWorkspacePane]
}

@Observable
final class SyncFakeServerClient: CodevisorServerClienting, @unchecked Sendable {
  var _infoCloudDeviceId: String?
  var _infoFeatures: [String]?
  var _infoPlatform = "darwin"
  var _infoMaxUploadBytes: Int?
  var capabilitiesHandler: (@Sendable (String) async throws -> ServerCapabilities)?
  var resolvedCapabilitiesHandler: (@Sendable (String, String, [String: String]) async throws -> ServerCapabilities)?
  var skillsList = ServerSkillsList()
  var _bots: [ServerBot] = []
  var _threads: [String: [ServerThread]] = [:]
  var _threadMessages: [String: [ServerThreadMessage]] = [:]
  let feed = FakeFeed()
  var sandboxProfilesList: [ServerSandboxProfile] = []
  var sandboxAvailabilityList: [ServerSandboxAvailability] = []
  var sandboxCreateHandler: (@Sendable (ServerSandboxRequest) async throws -> ServerSandbox)?
  var sandboxClaimHandler: (@Sendable (String, UUID) async throws -> ServerSandbox)?
  private var sandboxRecords: [ServerSandbox] = []

  func sandboxProfiles() async throws -> [ServerSandboxProfile] { sandboxProfilesList }
  func sandboxAvailability() async throws -> [ServerSandboxAvailability] { sandboxAvailabilityList }
  func sandboxes() async throws -> [ServerSandbox] {
    lock.withLock {
      defer {
        for index in sandboxRecords.indices {
          guard let refusal = refusalsToTell.removeValue(forKey: sandboxRecords[index].id) else { continue }
          sandboxRecords[index].state = "ready"
          sandboxRecords[index].backupError = refusal
        }
      }
      return sandboxRecords
    }
  }

  func createSandbox(_ request: ServerSandboxRequest) async throws -> ServerSandbox {
    guard let sandboxCreateHandler else { throw CodevisorServerClientError.invalidResponse }
    let sandbox = try await sandboxCreateHandler(request)
    lock.withLock { sandboxRecords.append(sandbox) }
    return sandbox
  }

  func claimSandboxWorkspace(id: String, workspaceId: UUID) async throws -> ServerSandbox {
    guard let sandboxClaimHandler else { throw CodevisorServerClientError.invalidResponse }
    return try await sandboxClaimHandler(id, workspaceId)
  }

  var sandboxDestroyError: (any Error)?
  var sandboxRefusal: String?
  private var refusalsToTell: [String: String] = [:]
  private(set) var sandboxesDestroyedWithChats: [String] = []

  func destroySandbox(id: String, discardingChats: Bool) async throws {
    if let sandboxDestroyError { throw sandboxDestroyError }
    lock.withLock {
      if discardingChats { sandboxesDestroyedWithChats.append(id) }
      guard let sandboxRefusal, let index = sandboxRecords.firstIndex(where: { $0.id == id }) else {
        sandboxRecords.removeAll { $0.id == id }
        return
      }
      sandboxRecords[index].state = "destroying"
      sandboxRecords[index].backupError = "An older refusal"
      refusalsToTell[id] = sandboxRefusal
    }
  }

  var botCreateHandler: (@Sendable (ServerCreateBotRequest) async throws -> ServerBot)?
  var botForkHandler: (@Sendable (String, ServerForkBotRequest) async throws -> ServerBot)?
  var cloneAccessHandler: (@Sendable (String) -> ServerProjectCloneAccess)?
  var botProjectError: (any Error)?
  var voiceCallHandler: (@Sendable (ServerStartVoiceCallRequest) async throws -> ServerVoiceCall)?
  var voicePreviewHandler: (@Sendable (ServerStartVoicePreviewRequest) async throws -> ServerVoicePreview)?
  var _endedVoiceCalls: [String] = []
  var _previewedVoices: [String] = []
  let voiceCallEnded = TestSignal()
  var listedProjects: [ServerProject]?
  var composerSkillsHandler: (@Sendable (UUID?, UUID?) async throws -> [ServerComposerSkill])?
  var uploadFileHandler: (@Sendable (String, String, Data) async throws -> ServerFileMetadata)?
  var workspaceSnapshotHandler: (@Sendable () async throws -> FakeWorkspaceSnapshot)?
  var workspaceRenameHandler: (@Sendable (UUID, String, Bool) async throws -> Void)?
  var sessionRenameHandler: (@Sendable (ChatSession) async throws -> Void)?
  private var _workspaceRenameNames: [String] = []
  private var _sessionRenameNames: [String] = []
  var workspaceRenameNames: [String] { lock.withLock { _workspaceRenameNames } }
  var sessionRenameNames: [String] { lock.withLock { _sessionRenameNames } }

  var harnessUpdateHandler: (@Sendable (String) async throws -> ServerHarnessOperationStarted)?
  var harnessReadGate: (@Sendable () async -> Void)?
  var _harnessCheckScopes: [[String]?] = []
  var applyProgressReports: [ServerUpdateApplyState] = []
  var _directPathRequests: [Bool] = []
  let directPathRequested = TestSignal()
  var applyingProgressReports = false
  let lock = NSLock()
  private var _projects: [ServerProject]
  var _sessions: [ServerSession]
  private var _workspaces: [ServerWorkspace]
  var _panes: [ServerWorkspacePane]?
  private var continuations: [AsyncThrowingStream<ServerEventEnvelope, any Error>.Continuation] = []
  private var emittedEvents: [ServerEventEnvelope] = []
  var nextEventId = 1
  private var _listSessionCallCount = 0
  private var _workspaceSnapshotCallCount = 0
  private var _paneMutationLog: [String] = []

  init(
    projects: [ServerProject],
    sessions: [ServerSession],
    workspaces: [ServerWorkspace] = [],
    panes: [ServerWorkspacePane]? = nil
  ) {
    _projects = projects
    _sessions = sessions
    _workspaces = workspaces
    _panes = panes
  }

  func uploadFile(name: String, mimeType: String, data: Data) async throws -> ServerFileMetadata {
    guard let uploadFileHandler else { throw CodevisorServerClientError.invalidResponse }
    return try await uploadFileHandler(name, mimeType, data)
  }

  func uploadFile(name: String, mimeType: String, fileURL: URL) async throws -> ServerFileMetadata {
    try await uploadFile(name: name, mimeType: mimeType, data: Data(contentsOf: fileURL))
  }

  func setSessions(_ sessions: [ServerSession]) {
    lock.withLock { _sessions = sessions }
  }

  func setProjects(_ projects: [ServerProject]) {
    lock.withLock { _projects = projects }
  }

  func setWorkspaces(_ workspaces: [ServerWorkspace]) {
    lock.withLock { _workspaces = workspaces }
  }

  func setPanes(_ panes: [ServerWorkspacePane]) {
    lock.withLock { _panes = panes }
  }

  var listSessionCallCount: Int { lock.withLock { _listSessionCallCount } }
  var eventStreamSubscriberCount: Int { lock.withLock { continuations.count } }
  var workspaceSnapshotCallCount: Int { lock.withLock { _workspaceSnapshotCallCount } }
  var sessions: [ServerSession] { lock.withLock { _sessions } }
  var workspaces: [ServerWorkspace] { lock.withLock { _workspaces } }
  var workspacePanes: [ServerWorkspacePane]? { lock.withLock { _panes } }
  var paneMutationLog: [String] { lock.withLock { _paneMutationLog } }

  func emit(kind: String, subjectId: String, payload: JSONValue = .null) {
    let (event, targets): (ServerEventEnvelope, [AsyncThrowingStream<ServerEventEnvelope, any Error>.Continuation]) =
      lock.withLock {
        let navigation = navigationEvent(kind: kind, subjectId: subjectId, payload: payload)
        let event = ServerEventEnvelope(
          id: nextEventId,
          serverId: "local",
          kind: navigation == nil ? kind : "navigation.changed",
          subjectId: subjectId,
          createdAt: "2026-06-30T00:00:02.000Z",
          payload: navigation ?? payload
        )
        nextEventId += 1
        emittedEvents.append(event)
        return (event, continuations)
      }
    for continuation in targets {
      continuation.yield(event)
    }
  }

  func latestShellEventCursor() async throws -> Int {
    lock.withLock { nextEventId - 1 }
  }

  func finishEventStreams(throwing error: (any Error)? = nil) {
    let targets = lock.withLock {
      let targets = continuations
      continuations.removeAll()
      return targets
    }
    for continuation in targets { continuation.finish(throwing: error) }
  }

  func eventStream(since: Int) -> AsyncThrowingStream<ServerEventEnvelope, any Error> {
    AsyncThrowingStream { continuation in
      let backlog: [ServerEventEnvelope] = lock.withLock {
        continuations.append(continuation)
        return emittedEvents.filter { $0.id > since }
      }
      for event in backlog {
        continuation.yield(event)
      }
    }
  }

  func navigationSnapshot() async throws -> ServerNavigationSnapshot {
    let (cursor, handler) = lock.withLock {
      _workspaceSnapshotCallCount += 1
      return (nextEventId - 1, workspaceSnapshotHandler)
    }
    let state =
      try await handler?()
      ?? lock.withLock { FakeWorkspaceSnapshot(workspaces: _workspaces, panes: _panes ?? []) }
    return ServerNavigationSnapshot(
      eventCursor: cursor, projects: lock.withLock { _projects }, sessions: try await listSessions(),
      workspaces: state.workspaces, panes: state.panes)
  }

  private func navigationEvent(kind: String, subjectId: String, payload: JSONValue) -> JSONValue? {
    let table: String
    if kind.hasPrefix("workspace.pane.") {
      table = "workspace_panes"
    } else if kind.hasPrefix("workspace.") {
      table = "workspaces"
    } else if kind.hasPrefix("session.") && kind != "session.output" {
      table = "sessions"
    } else if kind.hasPrefix("project.") && kind != "project.setup" {
      table = "projects"
    } else {
      return nil
    }
    func same(_ id: String) -> Bool { id.caseInsensitiveCompare(subjectId) == .orderedSame }
    let record: JSONValue?
    if payload["id"]?.stringValue != nil {
      record = payload
    } else {
      switch table {
      case "workspaces": record = _workspaces.first(where: { same($0.id) }).map(navigationFixtureJSON)
      case "workspace_panes": record = _panes?.first(where: { same($0.id) }).map(navigationFixtureJSON)
      case "sessions": record = _sessions.first(where: { same($0.id) }).map(navigationFixtureJSON)
      default: record = _projects.first(where: { same($0.id) }).map(navigationFixtureJSON)
      }
    }
    var deleted: [JSONValue] = []
    if kind.hasSuffix(".deleted") {
      func remove(_ table: String, _ id: String) {
        deleted.append(.object(["table": .string(table), "id": .string(id)]))
      }
      remove(table, subjectId)
      let workspaces =
        table == "projects"
        ? _workspaces.filter { same($0.projectId) }.map(\.id) : table == "workspaces" ? [subjectId] : []
      for id in workspaces where id != subjectId { remove("workspaces", id) }
      for pane in _panes ?? []
      where workspaces.contains(where: { $0.caseInsensitiveCompare(pane.workspaceId) == .orderedSame })
        || (table == "sessions" && pane.resourceKind == "session" && same(pane.resourceId ?? ""))
      {
        remove("workspace_panes", pane.id)
      }
      if table == "projects" {
        for session in _sessions where same(session.projectId) { remove("sessions", session.id) }
      }
    }
    var result: [String: JSONValue] = [
      "eventCursor": .number(Double(nextEventId)),
      "projects": .array([]), "sessions": .array([]), "workspaces": .array([]), "panes": .array([]),
      "deleted": .array(deleted),
    ]
    if deleted.isEmpty, let record { result[table == "workspace_panes" ? "panes" : table] = .array([record]) }
    return .object(result)
  }

  func listProjects() async throws -> [ServerProject] { lock.withLock { listedProjects ?? _projects } }
  func listSessions() async throws -> [ServerSession] {
    lock.withLock {
      _listSessionCallCount += 1
      return _sessions
    }
  }
  func reorderWorkspace(id: UUID, position: String, expectedRevision: Int) async throws -> ServerWorkspace {
    try lock.withLock {
      guard let index = _workspaces.firstIndex(where: { UUID(uuidString: $0.id) == id }) else {
        throw CodevisorServerClientError.httpStatus(404, "Missing workspace")
      }
      _workspaces[index].sidebarPosition = position
      _workspaces[index].sidebarOrderRevision = (_workspaces[index].sidebarOrderRevision ?? 1) + 1
      return _workspaces[index]
    }
  }
  func renameWorkspace(id: UUID, name: String, hasCustomName: Bool) async throws {
    let handler = lock.withLock {
      _workspaceRenameNames.append(name)
      return workspaceRenameHandler
    }
    try await handler?(id, name, hasCustomName)
    try lock.withLock {
      guard let index = _workspaces.firstIndex(where: { UUID(uuidString: $0.id) == id }) else {
        throw CodevisorServerClientError.httpStatus(404, "Missing workspace")
      }
      _workspaces[index].name = name
      _workspaces[index].hasCustomName = hasCustomName
    }
  }
  func renameSession(_ session: ChatSession) async throws -> ServerSession {
    let handler = lock.withLock {
      _sessionRenameNames.append(session.title)
      return sessionRenameHandler
    }
    try await handler?(session)
    return try lock.withLock {
      guard let index = _sessions.firstIndex(where: { UUID(uuidString: $0.id) == session.id }) else {
        throw CodevisorServerClientError.httpStatus(404, "Missing chat")
      }
      _sessions[index].title = session.title
      return _sessions[index]
    }
  }
  func upsertWorkspacePane(_ pane: ServerWorkspacePane) async throws -> ServerWorkspacePane? {
    lock.withLock { () -> ServerWorkspacePane? in
      _paneMutationLog.append("upsert")
      guard _panes != nil else { return nil }
      _panes?.removeAll { $0.id.caseInsensitiveCompare(pane.id) == .orderedSame }
      _panes?.append(pane)
      return pane
    }
  }

  func promoteWorkspacePaneToChat(
    _ pane: ServerWorkspacePane,
    session: ChatSession
  ) async throws -> ServerWorkspacePanePromotion? {
    lock.withLock {
      guard
        let paneIndex = _panes?.firstIndex(where: {
          $0.id.caseInsensitiveCompare(pane.id) == .orderedSame
        }),
        let sessionIndex = _sessions.firstIndex(where: {
          UUID(uuidString: $0.id) == session.id
        })
      else { return nil }
      var promoted = pane
      promoted.revision = (_panes?[paneIndex].revision ?? 0) + 1
      _panes?[paneIndex] = promoted
      _sessions[sessionIndex].workspaceId = pane.workspaceId
      return ServerWorkspacePanePromotion(
        pane: promoted,
        session: _sessions[sessionIndex]
      )
    }
  }

  func closeWorkspacePane(workspaceId: UUID, paneId: UUID) async throws -> ServerWorkspacePane? {
    lock.withLock { () -> ServerWorkspacePane? in
      _paneMutationLog.append("close")
      guard let panes = _panes else { return nil }
      let workspacePaneIndices = panes.indices.filter {
        panes[$0].workspaceId.caseInsensitiveCompare(workspaceId.uuidString) == .orderedSame
      }
      guard
        let index = workspacePaneIndices.first(where: {
          panes[$0].id.caseInsensitiveCompare(paneId.uuidString) == .orderedSame
        })
      else { return nil }
      _panes?.remove(at: index)
      return nil
    }
  }

  var currentVersion = "0.1.0"
  var latestVersion = "0.1.0"
  var installedVersionAfterUpdate: String?
  var installedBuildNumberAfterUpdate: Int?
  var updateApplied = false
  var bootId = "boot-before-update"
  var downtimeRemaining = 0
  var restartDowntime = 3
  var _migrationReports: [ServerMigrationProgress] = []
  var _migrationFailure: String?
  var _migrationArmed = false
  var _migrationActive = false
  var _infoId = "local"
  var _appliedUpdates = 0
  var _updateInfoChannels: [ServerUpdateChannel] = []
  var _updateInfoRefreshes: [Bool] = []
  var _appliedChannels: [ServerUpdateChannel] = []
  var _busy = false
  var _drainPollsRemaining = 0
  var _updateRunActivePolls = 0
  var _updateRunSettled = ServerUpdateRunState.idle
  var updateRunUnsupported = false
  var updateRunRefusal: (any Error)?
  var neverRestarts = false
  var currentBuildNumber: Int?
  var targetBuildNumber: Int?
  var applyFailureMessage: String?
  var applyRejection: (any Error)?
  var applyRejectionDowntime = 0
  var lastApply: ServerUpdateApplyState?
  var _harnesses: [ServerHarness] = []
  var _operationLog: [String] = []
  var _harnessesSyncApplied: [String] = []
  var _syncEntries: [String: [ServerSyncEntry]] = [:]
  var _skillBlobs: [String: Data] = [:]
  var _wantedSkills: [(directoryName: String, hash: String)] = []
  var _appliedSkillHashes: Set<String> = []

  struct ServerDownError: Error {}
}
