import CodevisorClient
import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite("A destroyed sandbox's saved work waiting in the cloud, in the archived list")
struct KeptArchivedWorkspaceTests {
  let project = Project.fromFolder(URL(fileURLWithPath: "/src/app"), serverId: "m")

  func archived(_ name: String, at seconds: TimeInterval, id: UUID = UUID()) -> Workspace {
    var workspace = Workspace(
      id: id, name: name, hasCustomName: true, rootDirectory: nil, serverId: "m", projectId: project.id,
      centerTabs: [.placeholder()], createdAt: Date(timeIntervalSince1970: 0), isArchived: true,
      isServerSynced: true)
    workspace.archivedAt = Date(timeIntervalSince1970: seconds)
    return workspace
  }

  @Test("sits among the other archived workspaces by when it was archived, with the same entry they have")
  func orderedAmongTheOthers() async {
    let newer = archived("Update README badges", at: 300)
    let older = archived("Fix login redirect", at: 100)
    let kept = archived("Add retry to uploads", at: 200)
    let fixture = NavigationFixture()
    await fixture.install(machineId: "m", projects: [project], sessions: [], workspaces: [newer, older])

    fixture.store.workspaceEntries.setKept([kept])

    #expect(fixture.store.workspaceEntries.archived.map(\.id) == [newer.id, kept.id, older.id])
    #expect(fixture.store.workspaceEntries.entry(kept.id).workspace?.name == "Add retry to uploads")
  }

  @Test("gives way to a machine's copy of the same workspace once one has it, without a second row")
  func machineCopyWins() async {
    let other = archived("Fix login redirect", at: 100)
    let kept = archived("Add retry to uploads", at: 200)
    let fixture = NavigationFixture()
    await fixture.install(machineId: "m", projects: [project], sessions: [], workspaces: [other])
    fixture.store.workspaceEntries.setKept([kept])
    let entry = fixture.store.workspaceEntries.entry(kept.id)

    var claimed = archived("Add retry to uploads", at: 200, id: kept.id)
    claimed.hostServerId = "m"
    await fixture.install(machineId: "m", projects: [project], sessions: [], workspaces: [other, claimed], cursor: 9)

    #expect(fixture.store.workspaceEntries.archived.map(\.id) == [kept.id, other.id])
    #expect(entry.workspace?.name == "Add retry to uploads")
    #expect(fixture.store.workspaceEntries.holds(kept.id))
  }
}
