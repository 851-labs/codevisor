import CodevisorClient
import Foundation
import Testing

@testable import CodevisorCore

@MainActor
struct NavigationOutboxTests {
  @Test("Only an accepted sandbox archive changes the sidebar, and only once")
  func deferredArchive() throws {
    let outbox = NavigationOutbox(store: InMemoryStore())
    var moves = 0
    outbox.enqueueArchive(workspaceId: workspaceId, machineId: "m") { moves += 1 }
    let request = try #require(outbox.entries.first)
    outbox.inFlight.insert(request.id)
    outbox.enqueueArchive(workspaceId: workspaceId, machineId: "m") { moves += 1 }
    #expect(outbox.entries.count == 1)
    #expect(outbox.entries(for: "m").isEmpty)
    #expect(moves == 0)
    outbox.markAccepted(request.id, cursor: 1, at: Date())
    #expect(outbox.entries(for: "m").count == 1)
    #expect(moves == 1)
  }

  let workspaceId = UUID()

  @Test("An unsent change replaces the older one with the same key, keeping the order of different changes")
  func coalescesInPlace() {
    let outbox = NavigationOutbox(store: InMemoryStore())
    outbox.enqueue(.renameWorkspace(workspaceId: workspaceId, name: "A", hasCustomName: true), machineId: "m")
    outbox.enqueue(.setWorkspaceArchived(workspaceId: workspaceId, isArchived: true), machineId: "m")
    outbox.enqueue(.renameWorkspace(workspaceId: workspaceId, name: "B", hasCustomName: true), machineId: "m")
    #expect(
      outbox.entries.map(\.intent) == [
        .renameWorkspace(workspaceId: workspaceId, name: "B", hasCustomName: true),
        .setWorkspaceArchived(workspaceId: workspaceId, isArchived: true),
      ])
    outbox.enqueue(.renameWorkspace(workspaceId: workspaceId, name: "C", hasCustomName: true), machineId: "other")
    #expect(outbox.entries.count == 3)
  }

  @Test("A change never merges into a request that is already being sent")
  func doesNotCoalesceInFlight() {
    let outbox = NavigationOutbox(store: InMemoryStore())
    outbox.enqueue(.renameWorkspace(workspaceId: workspaceId, name: "A", hasCustomName: true), machineId: "m")
    outbox.inFlight.insert(outbox.entries[0].id)
    outbox.enqueue(.renameWorkspace(workspaceId: workspaceId, name: "B", hasCustomName: true), machineId: "m")
    #expect(outbox.entries.count == 2)
  }

  @Test("An accepted change leaves once the cache reaches its cursor, or a later snapshot replaces the cache")
  func retirement() {
    let outbox = NavigationOutbox(store: InMemoryStore())
    let accepted = Date(timeIntervalSince1970: 100)
    outbox.enqueue(.renameWorkspace(workspaceId: workspaceId, name: "A", hasCustomName: true), machineId: "m")
    outbox.enqueue(.setWorkspaceArchived(workspaceId: workspaceId, isArchived: true), machineId: "m")
    outbox.markAccepted(outbox.entries[0].id, cursor: 10, at: accepted)
    outbox.markAccepted(outbox.entries[1].id, cursor: 20, at: accepted)

    #expect(!outbox.retire(machineId: "m", cursor: 9, snapshotRequestedAt: nil))
    #expect(outbox.retire(machineId: "m", cursor: 10, snapshotRequestedAt: nil))
    #expect(outbox.entries.count == 1)
    #expect(!outbox.retire(machineId: "m", cursor: 1, snapshotRequestedAt: accepted.addingTimeInterval(-1)))
    #expect(outbox.retire(machineId: "m", cursor: 1, snapshotRequestedAt: accepted.addingTimeInterval(1)))
    #expect(outbox.entries.isEmpty)
  }

  @Test("A pending change is never retired by the cache, only accepted ones")
  func pendingStays() {
    let outbox = NavigationOutbox(store: InMemoryStore())
    outbox.enqueue(.renameWorkspace(workspaceId: workspaceId, name: "A", hasCustomName: true), machineId: "m")
    outbox.retire(machineId: "m", cursor: .max, snapshotRequestedAt: .distantFuture)
    #expect(outbox.entries.count == 1)
  }

  @Test("A request that keeps failing is given up after the attempt limit")
  func attemptLimit() {
    let outbox = NavigationOutbox(store: InMemoryStore())
    outbox.enqueue(.renameWorkspace(workspaceId: workspaceId, name: "A", hasCustomName: true), machineId: "m")
    let id = outbox.entries[0].id
    for _ in 1..<NavigationOutbox.maximumAttempts { #expect(outbox.noteFailure(id)) }
    #expect(!outbox.noteFailure(id))
    #expect(outbox.entries.isEmpty)
  }

  @Test("Waiting changes survive the app being killed")
  func persistence() {
    let store = InMemoryStore()
    let outbox = NavigationOutbox(store: store)
    outbox.enqueue(.setWorkspaceArchived(workspaceId: workspaceId, isArchived: true), machineId: "m")
    PersistenceEncoding.drain()
    let reopened = NavigationOutbox(store: store)
    #expect(reopened.entries.map(\.intent) == [.setWorkspaceArchived(workspaceId: workspaceId, isArchived: true)])
  }

  @Test("An expected chat leaves once the server lists it")
  func expectedSessionRetires() {
    let outbox = NavigationOutbox(store: InMemoryStore())
    let chat = ChatSession(projectId: UUID(), title: "New Chat")
    outbox.enqueue(.expectSession(chat), machineId: "m")
    #expect(!outbox.retireExpectedSessions(machineId: "m", listed: [UUID()]))
    #expect(outbox.retireExpectedSessions(machineId: "m", listed: [chat.id]))
    #expect(outbox.entries.isEmpty)
  }

  @Test("A project expected from a first send waits unsent and leaves once the server lists it")
  func expectedProjectRetires() {
    let outbox = NavigationOutbox(store: InMemoryStore())
    let project = Project.scratchAwaitingFolder(serverId: "m")
    outbox.enqueue(.expectProject(project), machineId: "m")
    #expect(outbox.entries.map(\.intent.isSentElsewhere) == [true])
    #expect(!outbox.retireListedProjects(machineId: "m", listed: [UUID()]))
    #expect(outbox.retireListedProjects(machineId: "m", listed: [project.id]))
    #expect(outbox.entries.isEmpty)
  }

  @Test("An accepted new project leaves once the server lists it, even before the cache reaches its cursor")
  func acceptedProjectRetires() {
    let outbox = NavigationOutbox(store: InMemoryStore())
    let project = Project.fromFolder(URL(fileURLWithPath: "/tmp/widget"), serverId: "m")
    outbox.enqueue(.upsertProject(project), machineId: "m")
    #expect(!outbox.retireListedProjects(machineId: "m", listed: [project.id]))
    outbox.markAccepted(outbox.entries[0].id, cursor: 10, at: Date())
    #expect(!outbox.retireListedProjects(machineId: "m", listed: [UUID()]))
    #expect(outbox.retireListedProjects(machineId: "m", listed: [project.id]))
    #expect(outbox.entries.isEmpty)
  }

  @Test(
    "Failures are sorted into done, refused, and try again",
    arguments: [
      (404, true, NavigationOutboxExecutor.Outcome.alreadyDone),
      (404, false, .rejected),
      (409, false, .rejected),
      (408, false, .retryLater(countsAsAttempt: false)),
      (429, false, .retryLater(countsAsAttempt: false)),
      (500, false, .retryLater(countsAsAttempt: true)),
    ])
  func classification(status: Int, isRemoval: Bool, expected: NavigationOutboxExecutor.Outcome) {
    let error = CodevisorServerClientError.httpStatus(status, "")
    #expect(NavigationOutboxExecutor.classify(error, isRemoval: isRemoval) == expected)
  }

  @Test("An unreachable machine never uses up an attempt")
  func transportFailure() {
    #expect(
      NavigationOutboxExecutor.classify(URLError(.notConnectedToInternet), isRemoval: false)
        == .retryLater(countsAsAttempt: false))
  }
}

@MainActor
struct NavigationOutboxExecutorTests {
  @Test("A refused archive leaves the workspace open and shows the reason")
  func refusedArchive() async {
    let workspace = Workspace(
      name: "W", rootDirectory: "/w", serverId: "m", projectId: UUID(), centerTree: .leaf(PaneGroupState()),
      isServerSynced: true)
    let server = NavigationJournalServer(.fixture(cursor: 10))
    server.onRequest { _ in throw CodevisorServerClientError.httpStatus(409, "Push your local commits.") }
    let fixture = NavigationFixture()
    await fixture.install(machineId: "m", workspaces: [workspace])
    let reporter = ErrorReporter()
    fixture.store.executor.reporter = reporter
    fixture.store.executor.isMachineReady = { _ in true }
    fixture.store.executor.clientProvider = { _ in server }
    var moved = false
    fixture.store.archiveSandboxWorkspace(workspace) { moved = true }
    #expect(fixture.workspaces.workspace(id: workspace.id)?.isArchived == false)
    await fixture.store.executor.idle(machineId: "m")
    #expect(!moved)
    #expect(fixture.workspaces.workspace(id: workspace.id)?.isArchived == false)
    #expect(reporter.entries.first?.message == "Push your local commits.")
  }

  @Test("Requests reach the machine in the order they were made, and only once it is ready")
  func fifoAndReadiness() async {
    let workspace = Workspace(
      name: "W", rootDirectory: "/w", serverId: "m", projectId: UUID(), centerTree: .leaf(PaneGroupState()),
      isServerSynced: true)
    let fake = SyncFakeServerClient(projects: [], sessions: [], panes: [])
    let fixture = NavigationFixture()
    await fixture.install(machineId: "m", workspaces: [workspace])
    var ready = false
    fixture.store.executor.isMachineReady = { _ in ready }
    fixture.store.executor.clientProvider = { _ in fake }
    let pane = PaneDescriptorState(id: UUID(), kind: .terminal, name: "Terminal", terminalKey: "t1")
    fixture.workspaceSync.publishPane(pane, workspaceId: workspace.id)
    fixture.workspaceSync.deletePane(id: pane.id, workspaceId: workspace.id)
    let logs = PaneDescriptorState(id: UUID(), kind: .terminal, name: "Logs", terminalKey: "t2")
    fixture.workspaceSync.publishPane(logs, workspaceId: workspace.id)
    await fixture.store.executor.idle(machineId: "m")
    #expect(fake.paneMutationLog.isEmpty)

    ready = true
    fixture.store.executor.resume(machineId: "m")
    await fixture.store.executor.idle(machineId: "m")
    #expect(fake.paneMutationLog == ["close", "upsert"])
  }

  @Test("A draft workspace's requests wait until the server has the workspace")
  func draftHold() async {
    let fake = SyncFakeServerClient(projects: [], sessions: [], panes: [])
    let fixture = NavigationFixture()
    fixture.store.executor.isMachineReady = { _ in true }
    fixture.store.executor.clientProvider = { _ in fake }
    let chatId = UUID()
    let draft = fixture.workspaces.ensureWorkspace(
      for: WorkspaceSessionSeed(
        sessionId: chatId, initialName: "Draft", serverId: "m", projectId: UUID(), rootDirectory: "/d"),
      legacyGroups: nil)
    #expect(draft.isDraft)
    let pane = PaneDescriptorState(id: UUID(), kind: .terminal, name: "Terminal", terminalKey: "t1")
    fixture.store.enqueue(.upsertPane(pane, workspaceId: draft.id), machineId: "m")
    await fixture.store.executor.idle(machineId: "m")
    #expect(fake.paneMutationLog.isEmpty)

    var created = draft
    created.isServerSynced = true
    await fixture.install(machineId: "m", workspaces: [created], cursor: 2)
    #expect(fixture.workspaces.workspace(id: draft.id)?.isDraft == false)
    fixture.store.executor.resume(machineId: "m")
    await fixture.store.executor.idle(machineId: "m")
    #expect(fake.paneMutationLog == ["upsert"])
  }
}
