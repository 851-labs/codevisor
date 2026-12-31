import CodevisorCloud
import Foundation
import Testing

@testable import CodevisorCore

extension UpdateCenterTests {
  @Test("A failed Runpod check keeps the last version, shows pending updates and recovers on retry")
  func partialSandboxCheck() async throws {
    let servers = ["first", "second", "third"].map(makeRemote)
    let clients = servers.map { _ in SyncFakeServerClient(projects: [], sessions: []) }
    let controller = try makeController(
      fakes: Dictionary(uniqueKeysWithValues: zip(servers.map(\.id), clients)), remotes: [])
    defer { controller.stopEventSync() }
    let provider = signIn(controller, machines: servers)
    for index in servers.indices {
      provider.cloudMachines[index].ephemeral = CloudEphemeralOrigin(
        provider: "runpod", ownerDeviceId: "codevisor-cloud")
      clients[index].configureUpdate(current: index == 0 ? "1" : "2", latest: "2")
      await controller.refreshStatus(for: servers[index].id)
    }
    let center = UpdateCenter(machines: controller, appUpdate: AppUpdateModel(currentVersion: "1"))
    await center.refresh()

    clients[2].configureMigration(reports: [], failure: "Migrating", immediately: true)
    await center.backgroundRefresh()
    let group = try #require(center.sandboxGroups.first)
    #expect(controller.serverUpdateInfo(for: servers[2].id)?.currentVersion == "2")
    #expect(group.detailText == "3 running · 1 to update · 1 unchecked")
    #expect(group.uncheckedServers.map(\.machineId) == [servers[2].id])
    #expect(group.uncheckedServers.first?.versionCheckError == "Server is updating its data")
    #expect(group.failures.isEmpty)
    #expect(center.availableCount == 1)

    clients[2].configureMigration(reports: [])
    clients[2].configureUpdate(current: "2", latest: "3")
    await center.checkNewSandboxes(in: group.id)
    #expect(center.sandboxGroups.first?.detailText == "3 running · 2 to update")
    #expect(controller.serverUpdateInfo(for: servers[2].id)?.latestVersion == "3")
  }

  @Test("A provider updates only its outdated running servers, including one that needs to pause chats")
  func sandboxProviderUpdates() async throws {
    let servers = ["a", "b", "c", "d"].map(makeRemote)
    let clients = servers.map { _ in SyncFakeServerClient(projects: [], sessions: []) }
    for client in clients {
      client.configureUpdate(current: "1.0", latest: "2.0")
      client.configureHarnesses([makeHarness(updateAvailable: true)])
    }
    clients[0].configureDrain(polls: 2)
    clients[1].configureApplyFailure(message: "Download failed")
    clients[2].configureUpdate(current: "2.0", latest: "2.0")
    let controller = try makeController(
      fakes: Dictionary(uniqueKeysWithValues: zip(servers.map(\.id), clients)), remotes: [])
    defer { controller.stopEventSync() }
    let provider = signIn(controller, machines: servers)
    for index in servers.indices {
      let vendor = index == 3 ? "modal" : "e2b"
      provider.cloudMachines[index].ephemeral = CloudEphemeralOrigin(provider: vendor, ownerDeviceId: "codevisor-cloud")
      await controller.refreshStatus(for: servers[index].id)
    }
    let center = UpdateCenter(machines: controller, appUpdate: AppUpdateModel(currentVersion: "1"))
    await center.refresh(force: true)

    #expect(center.machineGroups.isEmpty)
    #expect(center.sandboxGroups.map(\.title) == ["E2B", "Modal"])
    #expect(center.availableCount == 2)
    #expect(clients.allSatisfy { $0.harnessCheckScopes.isEmpty })
    let e2b = try #require(center.sandboxGroups.first)
    await center.updateSandboxes(in: e2b.id)
    #expect(clients.map(\.appliedUpdates) == [1, 1, 0, 0])
    #expect(center.sandboxGroups.first?.detailText.contains("Download failed") == true)
    #expect(center.sandboxGroups.first?.failures.map(\.machineId) == [servers[1].id])
    #expect(controller.serverUpdateInfo(for: servers[0].id)?.currentVersion == "2.0")

    clients[1].configureUpdate(current: "1.0", latest: "2.0")
    await center.updateSandboxes(in: e2b.id)
    #expect(clients.map(\.appliedUpdates) == [1, 2, 0, 0])
    #expect(center.availableCount == 1)
    await center.updateAll()
    #expect(clients.map(\.appliedUpdates) == [1, 2, 0, 1])
    #expect(center.availableCount == 0)
  }

  @Test("A provider action and an earlier Update All snapshot skip a sandbox that disconnected")
  func rechecksSandboxBeforeInstall() async throws {
    let remote = makeRemote("sandbox")
    let client = SyncFakeServerClient(projects: [], sessions: [])
    client.configureUpdate(current: "1.0", latest: "2.0")
    let controller = try makeController(fakes: [remote.id: client], remotes: [])
    defer { controller.stopEventSync() }
    let provider = signIn(controller, machines: [remote])
    provider.cloudMachines[0].ephemeral = CloudEphemeralOrigin(provider: "modal", ownerDeviceId: "codevisor-cloud")
    await controller.refreshStatus(for: remote.id)
    let center = UpdateCenter(machines: controller, appUpdate: AppUpdateModel(currentVersion: "1"))
    await center.checkNewSandboxes()
    let group = try #require(center.sandboxGroups.first)
    let snapshot = try #require(group.servers.first)
    #expect(snapshot.updateAvailable)
    provider.cloudMachines[0].online = false
    await center.updateSandboxes(in: group.id)
    await center.install(snapshot)
    #expect(client.appliedUpdates == 0)
  }
}
