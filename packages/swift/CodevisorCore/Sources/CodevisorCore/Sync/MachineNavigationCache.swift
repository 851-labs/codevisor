import Foundation

struct MachineNavigationCache: Sendable {
  let machineId: String
  let snapshot: ServerNavigationSnapshot
  let projects: [Project]
  let sessions: [ChatSession]
  let assignments: [UUID: UUID]
  let isLaunchPreview: Bool
  let isCloudCopy: Bool
  private let omitsArchivedWorkspaces: Bool

  var eventCursor: Int { snapshot.eventCursor }

  var isEmpty: Bool { !omitsArchivedWorkspaces && snapshot.workspaces.isEmpty && snapshot.sessions.isEmpty }

  init(machineId: String, preview: NavigationCachePreview) {
    self.init(
      machineId: machineId, snapshot: preview.snapshot, isLaunchPreview: true,
      omitsArchivedWorkspaces: preview.omitsArchivedWorkspaces)
  }

  init(machineId: String, snapshot: ServerNavigationSnapshot) {
    self.init(machineId: machineId, snapshot: snapshot, isLaunchPreview: false, omitsArchivedWorkspaces: false)
  }

  init(machineId: String, cloudProjects: [ServerProject]) {
    self.init(
      machineId: machineId,
      snapshot: ServerNavigationSnapshot(
        eventCursor: 0, projects: cloudProjects, sessions: [], workspaces: [], panes: []),
      isLaunchPreview: true, omitsArchivedWorkspaces: false, isCloudCopy: true)
  }

  private init(
    machineId: String, snapshot: ServerNavigationSnapshot, isLaunchPreview: Bool, omitsArchivedWorkspaces: Bool,
    isCloudCopy: Bool = false
  ) {
    self.machineId = machineId
    self.snapshot = snapshot
    self.isLaunchPreview = isLaunchPreview
    self.isCloudCopy = isCloudCopy
    self.omitsArchivedWorkspaces = omitsArchivedWorkspaces
    var projects: [Project] = []
    for record in snapshot.projects {
      do {
        projects.append(try record.project(serverId: machineId))
      } catch {
        Log.sync.error("Dropping server project \(record.id, privacy: .public) that failed to map")
      }
    }
    var sessions: [ChatSession] = []
    var assignments: [UUID: UUID] = [:]
    for record in snapshot.sessions {
      do {
        let session = try record.chatSession(serverId: machineId)
        sessions.append(session)
        if let workspaceId = record.workspaceId.flatMap(UUID.init(uuidString:)) {
          assignments[session.id] = workspaceId
        }
      } catch {
        Log.sync.error("Dropping server session \(record.id, privacy: .public) that failed to map")
      }
    }
    self.projects = projects
    self.sessions = sessions
    self.assignments = assignments
  }

  static func build(machineId: String, snapshot: ServerNavigationSnapshot) async -> MachineNavigationCache {
    await Task.detached(priority: .userInitiated) {
      MachineNavigationCache(machineId: machineId, snapshot: snapshot)
    }.value
  }

  func applying(_ delta: ServerNavigationDelta) async -> MachineNavigationCache? {
    guard delta.eventCursor > snapshot.eventCursor else { return nil }
    return await Self.build(machineId: machineId, snapshot: delta.applying(to: snapshot))
  }
}
