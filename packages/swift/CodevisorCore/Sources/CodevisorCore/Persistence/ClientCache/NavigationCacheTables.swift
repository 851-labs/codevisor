import Foundation

struct NavigationCacheTables: Sendable {
  let database: ClientDatabase

  func write(
    _ snapshot: ServerNavigationSnapshot, over previous: ServerNavigationSnapshot?, machineId: String, at now: Date
  ) throws {
    try database.withTransaction {
      if previous == nil { try database.run(Self.deleteMachineSql, bindings: [.text(machineId)]) }
      try database.run(Self.upsertMachineSql, bindings: Self.machineBindings(snapshot, machineId: machineId, now: now))
      try Self.projects.write(snapshot, over: previous, machineId: machineId, in: database)
      try Self.workspaces.write(snapshot, over: previous, machineId: machineId, in: database)
      try Self.chats.write(snapshot, over: previous, machineId: machineId, in: database)
      try Self.panes.write(snapshot, over: previous, machineId: machineId, in: database)
      try Self.checkouts.write(snapshot, over: previous, machineId: machineId, in: database)
    }
  }

  func snapshot(machineId: String) throws -> ServerNavigationSnapshot? {
    guard let cursor = try eventCursor(machineId: machineId) else { return nil }

    return ServerNavigationSnapshot(
      eventCursor: cursor,
      projects: try Self.projects.read(machineId: machineId, from: database),
      sessions: try Self.chats.read(machineId: machineId, from: database),
      workspaces: try Self.workspaces.read(machineId: machineId, from: database),
      panes: try Self.panes.read(machineId: machineId, from: database),
      checkouts: try Self.checkouts.read(machineId: machineId, from: database))
  }

  func snapshots() throws -> [String: ServerNavigationSnapshot] {
    var snapshots: [String: ServerNavigationSnapshot] = [:]
    for machineId in try machineIds() {
      snapshots[machineId] = try snapshot(machineId: machineId)
    }
    return snapshots
  }

  func previews() throws -> [String: NavigationCachePreview] {
    var previews: [String: NavigationCachePreview] = [:]
    for machineId in try machineIds() {
      previews[machineId] = try preview(machineId: machineId)
    }
    return previews
  }

  func stored() throws -> [String: StoredNavigation] {
    var machines: [String: StoredNavigation] = [:]
    for machineId in try machineIds() {
      machines[machineId] = try stored(machineId: machineId)
    }
    return machines
  }

  static func snapshot(from stored: StoredNavigation) throws -> ServerNavigationSnapshot {
    ServerNavigationSnapshot(
      eventCursor: stored.eventCursor,
      projects: try projects.decode(stored.projects),
      sessions: try chats.decode(stored.chats),
      workspaces: try workspaces.decode(stored.workspaces),
      panes: try panes.decode(stored.panes),
      checkouts: try checkouts.decode(stored.checkouts))
  }

  private func preview(machineId: String) throws -> NavigationCachePreview? {
    guard let cursor = try eventCursor(machineId: machineId) else { return nil }

    let machine: [ClientDatabase.Binding] = [.text(machineId)]
    let workspaces = try Self.workspaces.read(Self.openWorkspacesSql, bindings: machine, from: database)
    let chats = try Self.chats.read(Self.openChatsSql, bindings: machine, from: database)
    let panes = try Self.panes.read(Self.openPanesSql, bindings: machine, from: database)
    let checkoutIds =
      workspaces.compactMap(\.defaultCheckoutId) + chats.compactMap(\.checkoutId)
      + panes.compactMap(\.checkoutId)
    let snapshot = ServerNavigationSnapshot(
      eventCursor: cursor,
      projects: try Self.projects.read(machineId: machineId, from: database),
      sessions: chats, workspaces: workspaces, panes: panes,
      checkouts: try checkouts(Set(checkoutIds.map { $0.lowercased() }), machineId: machineId))
    return NavigationCachePreview(
      snapshot: snapshot, omitsArchivedWorkspaces: try holdsArchivedWorkspaces(machineId: machineId))
  }

  private func stored(machineId: String) throws -> StoredNavigation? {
    guard let cursor = try eventCursor(machineId: machineId) else { return nil }

    return StoredNavigation(
      eventCursor: cursor,
      projects: try Self.projects.payloads(machineId: machineId, from: database),
      chats: try Self.chats.payloads(machineId: machineId, from: database),
      workspaces: try Self.workspaces.payloads(machineId: machineId, from: database),
      panes: try Self.panes.payloads(machineId: machineId, from: database),
      checkouts: try Self.checkouts.payloads(machineId: machineId, from: database))
  }

  private func checkouts(_ ids: Set<String>, machineId: String) throws -> [ServerCheckout] {
    let wanted = ids.sorted()
    var found: [ServerCheckout] = []
    for start in stride(from: 0, to: wanted.count, by: Self.checkoutsPerQuery) {
      let chunk = wanted[start..<min(start + Self.checkoutsPerQuery, wanted.count)]
      found += try Self.checkouts.read(
        Self.checkoutsSql(count: chunk.count), bindings: [.text(machineId)] + chunk.map { .text($0) },
        from: database)
    }
    return found
  }

  private func holdsArchivedWorkspaces(machineId: String) throws -> Bool {
    try !database.queryRows(Self.archivedWorkspaceSql, bindings: [.text(machineId)]) { _ in true }.isEmpty
  }

  func machineIds() throws -> [String] {
    try database.queryRows(Self.machineIdsSql, bindings: []) { $0.text(0) ?? "" }
  }

  func remove(machineId: String) throws {
    try database.run(Self.deleteMachineSql, bindings: [.text(machineId)])
  }

  private func eventCursor(machineId: String) throws -> Int? {
    try database.queryRows(Self.cursorSql, bindings: [.text(machineId)]) { Int($0.integer(0)) }.first
  }

  private static func machineBindings(
    _ snapshot: ServerNavigationSnapshot, machineId: String, now: Date
  ) -> [ClientDatabase.Binding] {
    [.text(machineId), .integer(Int64(snapshot.eventCursor)), .integer(Int64(now.timeIntervalSince1970))]
  }

  private static let projects = NavigationRecordTable<ServerProject>(
    table: "cache_projects", columnNames: ["name"], records: \.projects, id: \.id,
    columns: { [.text($0.name)] })

  private static let workspaces = NavigationRecordTable<ServerWorkspace>(
    table: "cache_workspaces",
    columnNames: ["project_id", "name", "is_archived", "sidebar_position", "updated_at"],
    records: \.workspaces, id: \.id,
    columns: { workspace in
      [
        .text(workspace.projectId), .text(workspace.name), .integer(workspace.isArchived ? 1 : 0),
        .optionalText(workspace.sidebarPosition), .optionalText(workspace.updatedAt),
      ]
    })

  private static let chats = NavigationRecordTable<ServerSession>(
    table: "cache_chats", columnNames: ["project_id", "workspace_id", "title", "updated_at"],
    records: \.sessions, id: \.id,
    columns: { chat in
      [.text(chat.projectId), .optionalText(chat.workspaceId), .text(chat.title), .optionalText(chat.updatedAt)]
    })

  private static let panes = NavigationRecordTable<ServerWorkspacePane>(
    table: "cache_panes", columnNames: ["workspace_id"], records: \.panes, id: \.id,
    columns: { [.text($0.workspaceId)] })

  private static let checkouts = NavigationRecordTable<ServerCheckout>(
    table: "cache_checkouts", columnNames: [], records: \.checkouts, id: \.id, columns: { _ in [] })

  private static let checkoutsPerQuery = 400

  private static func checkoutsSql(count: Int) -> String {
    let placeholders = Array(repeating: "?", count: count).joined(separator: ", ")
    return "SELECT payload FROM cache_checkouts WHERE machine_id = ? AND id IN (\(placeholders))"
  }

  private static let openWorkspacesSql =
    "SELECT payload FROM cache_workspaces WHERE machine_id = ? AND is_archived = 0"
  private static let openChatsSql = """
    SELECT payload FROM cache_chats AS chat WHERE chat.machine_id = ? AND NOT EXISTS (
        SELECT 1 FROM cache_workspaces AS workspace
        WHERE workspace.machine_id = chat.machine_id AND workspace.id = chat.workspace_id
          AND workspace.is_archived = 1)
    """
  private static let openPanesSql = """
    SELECT payload FROM cache_panes AS pane WHERE pane.machine_id = ? AND NOT EXISTS (
        SELECT 1 FROM cache_workspaces AS workspace
        WHERE workspace.machine_id = pane.machine_id AND workspace.id = pane.workspace_id
          AND workspace.is_archived = 1)
    """
  private static let archivedWorkspaceSql =
    "SELECT 1 FROM cache_workspaces WHERE machine_id = ? AND is_archived = 1 LIMIT 1"
  private static let upsertMachineSql = """
    INSERT INTO cache_machines (machine_id, event_cursor, synced_at) VALUES (?, ?, ?)
    ON CONFLICT(machine_id) DO UPDATE SET event_cursor = excluded.event_cursor, synced_at = excluded.synced_at
    """
  private static let deleteMachineSql = "DELETE FROM cache_machines WHERE machine_id = ?"
  private static let cursorSql = "SELECT event_cursor FROM cache_machines WHERE machine_id = ?"
  private static let machineIdsSql = "SELECT machine_id FROM cache_machines ORDER BY machine_id"
}
