import CodevisorClient
import CodevisorTestSupport
import Foundation
import Testing

@testable import CodevisorCore

@MainActor
@Suite(.timeLimit(.minutes(1)))
struct CloudProjectCopyTests {
  private let helloId = UUID()

  private func listed(_ name: String, on machineId: String, id: UUID? = nil) -> CloudAccountProject {
    CloudAccountProject(
      id: (id ?? helloId).uuidString.lowercased(), name: name,
      repoUrl: "https://github.com/octocat/\(name).git", repoKey: "github.com/octocat/\(name.lowercased())",
      machineId: machineId)
  }

  @Test("Lists a machine's projects from Codevisor Cloud's copy when this device has nothing from it")
  func seedsMachinesWithoutACache() async throws {
    let fixture = NavigationFixture()

    fixture.store.useCloudProjects([listed("Hello-World", on: "m-studio")])

    let project = try #require(fixture.projectList.projects.first)
    #expect(fixture.projectList.projects.count == 1)
    #expect(project.name == "Hello-World")
    #expect(project.serverId == "m-studio")
    #expect(project.repoUrl == "https://github.com/octocat/Hello-World.git")
    #expect(project.repoKey == "github.com/octocat/hello-world")
    #expect(fixture.store.isCacheEmpty(for: "m-studio"))
  }

  @Test("Keeps the machine's own synced projects over the cloud copy, and lets a real snapshot replace the copy")
  func machineSnapshotsWin() async throws {
    let fixture = NavigationFixture()
    let own = Project.fromFolder(URL(fileURLWithPath: "/tmp/own"), serverId: "m-studio")
    await fixture.install(machineId: "m-studio", projects: [own])

    fixture.store.useCloudProjects([listed("Hello-World", on: "m-studio"), listed("Emojis", on: "m-laptop")])
    #expect(Set(fixture.projectList.projects.map(\.name)) == ["own", "Emojis"])

    let real = Project.fromFolder(URL(fileURLWithPath: "/tmp/laptop-real"), serverId: "m-laptop")
    await fixture.install(machineId: "m-laptop", projects: [real])
    fixture.store.useCloudProjects([listed("Emojis", on: "m-laptop")])

    #expect(Set(fixture.projectList.projects.map(\.name)) == ["own", "laptop-real"])
  }

  @Test("Follows renames and removals in the cloud copy")
  func followsTheCopy() async throws {
    let fixture = NavigationFixture()

    fixture.store.useCloudProjects([listed("Hello-World", on: "m-studio")])
    fixture.store.useCloudProjects([listed("Renamed", on: "m-studio")])
    #expect(fixture.projectList.projects.map(\.name) == ["Renamed"])

    fixture.store.useCloudProjects([])
    #expect(fixture.projectList.projects.isEmpty)
    #expect(!fixture.store.hasCache(for: "m-studio"))
  }
}
