import CodevisorClient
import CodevisorTestSupport
import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite("Client cache launch preview", .timeLimit(.minutes(1)))
struct ClientCacheLaunchPreviewTests {
  @Test("The launch preview holds what is not archived, and the complete sidebar follows from the cache alone")
  func previewLeavesArchivedWorkspacesForLater() async throws {
    let fixture = try ClientCacheFixture()
    defer { fixture.tearDown() }
    let saved = SavedSidebar()
    let cache = try await saved.store(in: fixture)

    let preview = try #require(cache.loadNavigationPreview()["local"])
    let complete = try #require(await cache.completeNavigation()["local"])

    #expect(preview.snapshot.workspaces.map(\.name) == ["Open"])
    #expect(Set(preview.snapshot.sessions.map(\.title)) == ["Open chat", "Loose chat"])
    #expect(preview.snapshot.panes.map(\.workspaceId) == [saved.open.id.uuidString])
    #expect(preview.snapshot.checkouts.map(\.id) == ["checkout-open"])
    #expect(preview.snapshot.projects == saved.snapshot.projects)
    #expect(preview.omitsArchivedWorkspaces)
    #expect(Set(complete.workspaces.map(\.name)) == ["Open", "Archived"])
    #expect(Set(complete.sessions.map(\.title)) == ["Open chat", "Archived chat", "Loose chat"])
    #expect(complete.panes.count == 2)
    #expect(Set(complete.checkouts.map(\.id)) == ["checkout-open", "checkout-archived", "checkout-unused"])
  }

  @Test(
    "A sidebar update after a preview launch removes what the machine dropped, even archived work",
    arguments: [true, false])
  func updatesAfterAPreviewLaunchStillRemoveRows(completesFirst: Bool) async throws {
    let fixture = try ClientCacheFixture()
    defer { fixture.tearDown() }
    let saved = SavedSidebar()
    let cache = try await saved.store(in: fixture)
    _ = cache.loadNavigationPreview()
    if completesFirst { _ = await cache.completeNavigation() }

    cache.recordNavigation(saved.withoutArchivedWorkspace, machineId: "local")
    await cache.flush()

    let stored = try #require(try cache.navigation.snapshot(machineId: "local"))
    #expect(stored.workspaces.map(\.name) == ["Open"])
    #expect(Set(stored.sessions.map(\.title)) == ["Open chat", "Loose chat"])
    #expect(stored.eventCursor == saved.withoutArchivedWorkspace.eventCursor)
  }

  @Test("The stored sidebar never replaces what was written or forgotten since launch as the base for later updates")
  func storedSidebarDoesNotOverrideLaterWrites() {
    let saved = SavedSidebar()
    let history = NavigationWriteHistory()
    history.record(saved.withoutArchivedWorkspace, machineId: "written")
    history.record(nil, machineId: "forgotten")

    history.adoptStored(["written": saved.snapshot, "forgotten": saved.snapshot, "untouched": saved.snapshot])

    #expect(history.previous(machineId: "written") == saved.withoutArchivedWorkspace)
    #expect(history.previous(machineId: "forgotten") == nil)
    #expect(history.previous(machineId: "untouched") == saved.snapshot)
  }

  @Test("A launch shows open workspaces at once, and archived ones follow without the machine")
  func launchShowsOpenWorkspacesFirst() async throws {
    let fixture = try ClientCacheFixture()
    defer { fixture.tearDown() }
    let saved = SavedSidebar()
    let cache = try await saved.store(in: fixture, alsoArchivedOnlyOn: "retired")
    let launch = await Task.detached { ClientLaunchSnapshot.read(from: InMemoryStore(), cache: cache) }.value

    let navigation = NavigationFixture(launchSnapshot: launch, clientCache: cache)
    #expect(navigation.workspaces.workspace(id: saved.open.id)?.name == "Open")
    #expect(navigation.workspaces.workspace(id: saved.archived.id) == nil)
    #expect(!navigation.store.isCacheEmpty(for: "retired"))

    await awaitObserved {
      _ = navigation.store.revision
      return navigation.workspaces.workspace(id: saved.archived.id) != nil
    }
    #expect(navigation.workspaces.workspace(id: saved.archived.id)?.isArchived == true)
  }

  @Test("A sidebar the machine sent before the saved one finished loading is not replaced by it")
  func machineSidebarOutranksTheSavedOne() async throws {
    let fixture = try ClientCacheFixture()
    defer { fixture.tearDown() }
    let saved = SavedSidebar()
    let cache = try await saved.store(in: fixture)
    let store = NavigationCacheStore(
      preloaded: NavigationCacheStore.loadLaunchPreviews(from: cache), clientCache: cache)

    store.set(MachineNavigationCache(machineId: "local", snapshot: saved.withoutArchivedWorkspace))
    let completed = await store.completeLaunchPreviews()

    #expect(!completed)
    #expect(store.caches["local"]?.snapshot == saved.withoutArchivedWorkspace)
  }
}

@MainActor
private struct SavedSidebar {
  let open: Workspace
  let archived: Workspace
  let snapshot: ServerNavigationSnapshot
  let withoutArchivedWorkspace: ServerNavigationSnapshot

  init() {
    let project = Project.fromFolder(URL(fileURLWithPath: "/fixture/project"), serverId: "local")
    let openChat = ChatSession(projectId: project.id, serverId: "local", title: "Open chat")
    let archivedChat = ChatSession(projectId: project.id, serverId: "local", title: "Archived chat")
    let looseChat = ChatSession(projectId: project.id, serverId: "local", title: "Loose chat")
    open = Self.workspace("Open", chat: openChat, project: project)
    var archived = Self.workspace("Archived", chat: archivedChat, project: project)
    archived.isArchived = true
    self.archived = archived
    var snapshot = ServerNavigationSnapshot.fixture(
      projects: [project], sessions: [openChat, archivedChat, looseChat], workspaces: [open, archived], cursor: 4)
    snapshot.checkouts = ["checkout-open", "checkout-archived", "checkout-unused"].map {
      ServerCheckout(
        id: $0, serverId: "local", projectId: project.id.uuidString, path: "/fixture/\($0)",
        createdAt: "2026-09-08T17:45:00.000Z")
    }
    for index in snapshot.workspaces.indices {
      snapshot.workspaces[index].defaultCheckoutId =
        snapshot.workspaces[index].isArchived ? "checkout-archived" : "checkout-open"
    }
    self.snapshot = snapshot
    var remaining = snapshot
    remaining.eventCursor = 5
    remaining.workspaces.removeAll(where: \.isArchived)
    remaining.sessions.removeAll { $0.title == "Archived chat" }
    remaining.panes.removeAll { $0.workspaceId == archived.id.uuidString }
    withoutArchivedWorkspace = remaining
  }

  func store(
    in fixture: ClientCacheFixture, alsoArchivedOnlyOn machineId: String? = nil
  ) async throws -> ClientCache {
    let writer = try fixture.makeCache()
    writer.recordNavigation(snapshot, machineId: "local")
    if let machineId { writer.recordNavigation(archivedOnly, machineId: machineId) }
    await writer.flush()
    return try fixture.makeCache()
  }

  private var archivedOnly: ServerNavigationSnapshot {
    var only = snapshot
    only.workspaces.removeAll { !$0.isArchived }
    only.sessions.removeAll { $0.title != "Archived chat" }
    only.panes.removeAll { $0.workspaceId != archived.id.uuidString }
    return only
  }

  private static func workspace(_ name: String, chat: ChatSession, project: Project) -> Workspace {
    Workspace(
      name: name, rootDirectory: "/fixture/project", serverId: "local", projectId: project.id,
      centerTree: .leaf(.centerInitial(sessionId: chat.id)), isServerSynced: true)
  }
}
