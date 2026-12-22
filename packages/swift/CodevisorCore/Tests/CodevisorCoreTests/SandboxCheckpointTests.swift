import CodevisorClient
import CodevisorCloud
import Foundation
import Testing

@testable import CodevisorCore

@MainActor
struct SandboxCheckpointTests {
  @Test("Only the verified replacement gets the saved chats, once, without opening an archive")
  func handoff() async throws {
    let cloud = FakeCloudProvider()
    let key = try #require(CloudChannelCrypto.base64URLDecode("ESslYoY1yye14q2SNGUJcg8KdWQ6Mq-gUB0y3ztzlus"))
    cloud.appDeviceIdentity = CloudAppDeviceIdentity(
      deviceId: "phone", secretKey: key, publicKey: try CloudChannelCrypto.publicKey(forSecretKey: key))
    let replacement = CloudChannelCrypto.generateKeyPair()
    let box = CloudMachine(
      deviceId: "replacement", name: "Box", publicKey: replacement.publicKey,
      ephemeral: .init(provider: "daytona", ownerDeviceId: "codevisor-cloud"), online: true, lastSeenAt: "")
    cloud.cloudMachines = [box]
    let archive = CheckpointFixture()
    cloud.sandboxClient = CloudSandboxClient { method, path, body in
      try await archive.respond(method, path, body)
    }
    let archives = CloudArchivedSandboxes()
    archives.connect(to: { cloud }, machineHolds: { _ in false }, machineOf: { _ in "" }, publish: { _ in })
    cloud.isCloudRosterVerified = false
    await archives.refresh()
    cloud.isCloudRosterVerified = true
    cloud.cloudMachines[0].ephemeral?.ownerDeviceId = "unrelated"
    await archives.refresh()
    #expect(await archive.requests == 0)
    cloud.cloudMachines = [box]
    await archives.machinesChanged()
    await archives.machinesChanged()
    await archives.refresh()
    #expect(await archive.requests == 1)
    let package = try await archive.package()
    let opened = try package.open(secretKey: replacement.secretKey, deviceId: box.deviceId)
    #expect(String(decoding: opened, as: UTF8.self) == "{\"chatFiles\":[]}")
  }
}

private actor CheckpointFixture {
  private let sealed = [
    "{\"version\":1,\"sender\":\"tNIwwkP_vUVeniz-sCd0iPizoD8J3I-3RWVSQSIZEhY\",\"recipients\":[",
    "{\"deviceId\":\"phone\",\"ephemeralPublicKey\":\"ksv6TPlMtFn-GJtTbB-mq0f3l7ZQI3H9HX_TNk-7r",
    "w4\",\"key\":\"F_h8YAk7EsXqQe7RkgmYyM4P6uyUv8Rt5PHPZEfOPMQRBRG_LP9u9sgTpRTJ_Q9F\"}],\"nonc",
    "e\":\"kIpMy_WpkzXH5Y6p\",\"body\":\"HZ75WlVIqFmDLzbbyFKeTxlc3_J14hAUiVm3jpu7Z6c\"}",
  ].joined()
  var requests = 0
  var added: [SealedPackage.Recipient] = []

  func package() throws -> SealedPackage {
    var package = try SealedPackage.parse(sealed)
    package.recipients += added
    return package
  }

  func respond(_ method: String, _ path: String, _ body: Data?) throws -> (Data, Int) {
    switch (method, path) {
    case ("GET", "/api/sandboxes"):
      let listing = """
        [{"id":"box","state":"bootstrapping","createdOn":"codevisor-cloud","provider":"daytona","name":"Box",
        "deviceId":"replacement","keptInCloud":true,"restoresWorkspace":true}]
        """
      return (Data(listing.utf8), 200)
    case ("GET", "/api/sandbox-archives/box"):
      return (try JSONEncoder().encode(["sealed": sealed]), 200)
    case ("POST", "/api/sandbox-archives/box/recipients"):
      requests += 1
      added =
        try JSONDecoder().decode([String: [SealedPackage.Recipient]].self, from: body ?? Data())["recipients"] ?? []
      return (Data(), 204)
    default:
      return (Data(), 204)
    }
  }
}
