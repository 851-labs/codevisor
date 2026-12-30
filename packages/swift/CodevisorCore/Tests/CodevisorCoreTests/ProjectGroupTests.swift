import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite("ProjectGroup")
struct ProjectGroupTests {
  private func project(
    _ name: String,
    serverId: String,
    repoKey: String? = nil,
    createdAt: TimeInterval = 0,
    isScratch: Bool = false
  ) -> Project {
    var project = Project.fromFolder(
      URL(fileURLWithPath: "/srv/\(serverId)/\(name)"),
      serverId: serverId,
      createdAt: Date(timeIntervalSince1970: createdAt)
    )
    project.name = name
    project.repoKey = repoKey
    project.isScratch = isScratch
    return project
  }

  private func model(_ projects: [Project], sessions: [ChatSession] = []) -> ProjectListModel {
    let fixture = NavigationFixture()
    fixture.seed(projects: projects, sessions: sessions)
    return fixture.projectList
  }

  @Test("A project's route id keeps naming its group after the remote is reported")
  func routeIDSurvivesRegrouping() {
    var added = project("widget", serverId: "laptop", createdAt: 10)
    let routeID = ProjectGroup.routeID(for: added)
    #expect(ProjectGroup.grouping([added]).first?.isNamed(by: routeID) == true)

    added.repoKey = "github.com/acme/widget"
    let desktop = project("widget", serverId: "desktop", repoKey: "github.com/acme/widget", createdAt: 5)
    let other = project("docs", serverId: "laptop", createdAt: 20)
    let groups = ProjectGroup.grouping([added, desktop, other])

    #expect(groups.filter { $0.isNamed(by: routeID) }.map(\.id) == ["repo|github.com/acme/widget"])
  }

  @Test("The group index names each project by its group, including linked members on other machines")
  func indexFindsEachMembersGroup() {
    let laptop = project("widget", serverId: "laptop", repoKey: "github.com/acme/widget", createdAt: 20)
    let desktop = project("Widget Checkout", serverId: "desktop", repoKey: "github.com/acme/widget", createdAt: 10)
    let notes = project("notes", serverId: "desktop", createdAt: 40)

    let index = ProjectGroupIndex([notes, laptop, desktop])

    #expect(index.name(ofProject: laptop.id, onServer: "laptop") == "Widget Checkout")
    #expect(index.name(ofProject: notes.id, onServer: "desktop") == "notes")
    #expect(index.name(ofProject: laptop.id, onServer: "desktop") == nil)
  }

  @Test("A chat with no project has no project name, so its generated folder name never shows as one")
  func noProjectHasNoName() {
    let scratch = project("provolone", serverId: "laptop", isScratch: true)

    let index = ProjectGroupIndex([scratch])

    #expect(index.name(ofProject: scratch.id, onServer: "laptop") == nil)
  }

  @Test("Projects with the same repo key on different machines form one group")
  func linksAcrossMachines() {
    let laptop = project("widget", serverId: "laptop", repoKey: "github.com/acme/widget", createdAt: 20)
    let desktop = project("Widget Checkout", serverId: "desktop", repoKey: "github.com/acme/widget", createdAt: 10)
    let docs = project("docs", serverId: "laptop", repoKey: "github.com/acme/docs", createdAt: 30)
    let plain = project("notes", serverId: "desktop", createdAt: 40)

    let groups = ProjectGroup.grouping([plain, docs, laptop, desktop])

    #expect(
      groups.map(\.id) == [
        "project|desktop|\(plain.id.uuidString)",
        "repo|github.com/acme/docs",
        "repo|github.com/acme/widget",
      ])
    let widget = groups[2]
    #expect(widget.members.count == 2)
    #expect(widget.name == "Widget Checkout")
    #expect(widget.primary.serverId == "desktop")
    #expect(widget.members.map(\.serverId) == ["desktop", "laptop"])
    #expect(widget.member(on: "laptop")?.id == laptop.id)
    #expect(widget.member(on: "cloud") == nil)
    #expect(widget.contains(laptop))
    #expect(!widget.contains(plain))
    #expect(ProjectGroup.groupID(for: laptop) == widget.id)
  }

  @Test("Projects without a repo key never link, and scratch never links")
  func unlinkedProjectsStandAlone() {
    let one = project("same-name", serverId: "laptop", createdAt: 1)
    let two = project("same-name", serverId: "desktop", createdAt: 2)
    let scratch = project("burrito", serverId: "laptop", repoKey: "github.com/acme/widget", isScratch: true)
    let real = project("widget", serverId: "desktop", repoKey: "github.com/acme/widget")

    let groups = ProjectGroup.grouping([one, two, scratch, real])

    #expect(groups.count == 4)
    #expect(groups.allSatisfy { $0.members.count == 1 })
    #expect(ProjectGroup.groupID(for: scratch).hasPrefix("project|"))
    #expect(ProjectGroup.groupID(for: real) == "repo|github.com/acme/widget")
  }

  @Test("Fleet groups exclude scratch projects, and the most recently used member leads")
  func fleetGroupsAndSessions() {
    let laptop = project("widget", serverId: "laptop", repoKey: "github.com/acme/widget", createdAt: 5)
    let desktop = project("widget", serverId: "desktop", repoKey: "github.com/acme/widget", createdAt: 1)
    let scratch = project("burrito", serverId: "laptop", createdAt: 9, isScratch: true)
    func session(_ project: Project, title: String, at: TimeInterval) -> ChatSession {
      ChatSession(
        projectId: project.id,
        serverId: project.serverId,
        harnessId: "codex",
        title: title,
        origin: .codevisor,
        createdAt: Date(timeIntervalSince1970: at)
      )
    }
    let model = model(
      [laptop, desktop, scratch],
      sessions: [
        session(laptop, title: "laptop-old", at: 10),
        session(desktop, title: "desktop-new", at: 30),
        session(laptop, title: "laptop-mid", at: 20),
        session(scratch, title: "scratch", at: 40),
      ]
    )

    let groups = model.fleetActiveProjectGroups
    #expect(groups.map(\.id) == ["repo|github.com/acme/widget"])
    #expect(model.fleetProjectGroup(containing: laptop)?.id == groups[0].id)
    #expect(model.fleetProjectGroup(containing: scratch) == nil)
    #expect(model.mostRecentlyUsedMember(of: groups[0]).serverId == "desktop")
  }

  @Test("A group with no session history resolves to its primary member")
  func idleGroupResolvesToPrimary() {
    let laptop = project("widget", serverId: "laptop", repoKey: "github.com/acme/widget", createdAt: 5)
    let desktop = project("widget", serverId: "desktop", repoKey: "github.com/acme/widget", createdAt: 1)
    let model = model([laptop, desktop])
    let group = model.fleetActiveProjectGroups[0]
    #expect(model.mostRecentlyUsedMember(of: group).serverId == "desktop")
  }

  @Test("Workspace-recency ordering places a group where its first member appears")
  func workspaceRecencyOrdering() {
    let laptop = project("widget", serverId: "laptop", repoKey: "github.com/acme/widget", createdAt: 5)
    let desktop = project("widget", serverId: "desktop", repoKey: "github.com/acme/widget", createdAt: 1)
    let docs = project("docs", serverId: "laptop", repoKey: "github.com/acme/docs", createdAt: 9)
    let model = model([laptop, desktop, docs])
    func workspace(_ project: Project, createdAt: TimeInterval) -> Workspace {
      Workspace(
        name: "Workspace",
        rootDirectory: nil,
        serverId: project.serverId,
        projectId: project.id,
        centerTree: .leaf(PaneGroupState()),
        createdAt: Date(timeIntervalSince1970: createdAt)
      )
    }

    let ordered = model.fleetActiveProjectGroupsByWorkspaceRecency([
      workspace(docs, createdAt: 10),
      workspace(desktop, createdAt: 20),
    ])
    #expect(ordered.map(\.id) == ["repo|github.com/acme/widget", "repo|github.com/acme/docs"])
  }
}
