import CodevisorCore
import Foundation
import Testing
@testable import CodevisorCoreMac

@Suite("Local Mac development cloud sessions")
struct MacCloudCredentialsTests {
  private let clientData = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  private let local = URL(string: "http://localhost:40123")

  @Test("Apple-signed and remote sessions stay in Keychain")
  func keychain() {
    for (cloud, signed) in [(local, true), (URL(string: "https://api.codevisor.dev"), false), (nil, false)] {
      let store = MacCloudCredentials.store(cloud: cloud, hasSigningTeam: signed, clientData: clientData)
      #expect(store is KeychainCloudCredentialStore)
    }
  }

  @Test("Only the current user can read local test account files")
  func privateFiles() throws {
    defer { try? FileManager.default.removeItem(at: clientData) }
    let store = try developmentStore(in: "one")
    try store.removeToken()
    try store.saveToken("test-session")
    let files = FileManager.default
    let privateDirectory = clientData.appendingPathComponent("one/LocalDevCloud")
    let attributes = try files.attributesOfItem(atPath: privateDirectory.path)
    #expect(attributes[.posixPermissions] as? Int == 0o700)
    let stored = try files.contentsOfDirectory(at: privateDirectory, includingPropertiesForKeys: nil)
    let item = try #require(stored.first)
    let itemAttributes = try files.attributesOfItem(atPath: item.path)
    #expect(itemAttributes[.posixPermissions] as? Int == 0o600)
  }

  @Test("A rebuild keeps the worktree's dev session and pins without opening Keychain")
  func relaunch() throws {
    defer { try? FileManager.default.removeItem(at: clientData) }
    let first = try developmentStore(in: "one")
    try first.saveToken("test-session")
    try first.saveAppDeviceId("device")
    try first.saveAppSecretKey(Data([1, 2]))
    try first.savePinnedMachineKeys(["local": "pin"])
    first.saveRoster(CachedRoster(serverURL: "http://localhost:40123", userEmail: "dev@example.test", machines: []))

    let next = try developmentStore(in: "one")
    #expect(try next.token() == "test-session")
    #expect(try next.appDeviceId() == "device")
    #expect(try next.appSecretKey() == Data([1, 2]))
    #expect(try next.pinnedMachineKeys() == ["local": "pin"])
    #expect(next.loadRoster()?.userEmail == "dev@example.test")
    #expect(try developmentStore(in: "two").token() == nil)

    try next.removeToken()
    next.clearRoster()
    #expect(try developmentStore(in: "one").token() == nil)
    #expect(try developmentStore(in: "one").loadRoster() == nil)
    #expect(try developmentStore(in: "one").appDeviceId() == "device")
  }

  private func developmentStore(in worktree: String) throws -> any CloudCredentialStore {
    let store = MacCloudCredentials.store(
      cloud: local, hasSigningTeam: false, clientData: clientData.appendingPathComponent(worktree))
    try #require(!(store is KeychainCloudCredentialStore))
    return store
  }
}
