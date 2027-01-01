import CodevisorClient
import CryptoKit
import Foundation
import Testing

@testable import CodevisorMacHost

struct ScreenAdmissionTests {
  @Test func proofIsBoundToTheRequestedScreenAndRedeemsOnce() throws {
    let key = Curve25519.Signing.PrivateKey()
    let signer = ScreenSharingStartSigner(key: key.publicKey.rawRepresentation.hexEncoded) {
      try key.signature(for: $0)
    }
    var request = ServerScreenSharingRequest(
      operation: .start, workspaceId: UUID(), paneId: UUID(), viewerId: UUID(), displayId: UUID().uuidString)
    request.intent = .open
    request.app = .init(key: signer.key, name: "Test viewer")
    var challenges = ScreenSharingHostChallenges()
    let challenge = challenges.mint(hostKey: String(repeating: "a", count: 64), now: 0)
    request.proof = try .init(of: request, answering: challenge, signer: signer)
    var changed = request
    changed.displayId = "simulator:" + UUID().uuidString
    var other = challenges
    let redirected = other.redeem(provedBy: changed, now: 1)
    let accepted = challenges.redeem(provedBy: request, now: 1)
    let replayed = challenges.redeem(provedBy: request, now: 2)
    #expect(!redirected)
    #expect(accepted)
    #expect(!replayed)
  }

  @Test func closedStreamDrainsInOrderAndEndsTheReader() async throws {
    let stream = ScreenStream(id: 10, operation: 11)
    #expect(stream.push(Data([1])))
    #expect(stream.push(Data([2])))
    stream.end()
    #expect(try await stream.receive() == Data([1]))
    #expect(try await stream.receive() == Data([2]))
    #expect(try await stream.receive() == nil)
  }

  @Test func unnamedSimulatorDisplaysPreferTheMainFramebufferRegardlessOfPortOrder() {
    let auxiliary = SimulatorRuntime.Screen(descriptor: NSObject(), screenID: 2, name: "primary", type: 1)
    let main = SimulatorRuntime.Screen(descriptor: NSObject(), screenID: 1, name: "primary", type: 0)
    let cover = SimulatorRuntime.Screen(descriptor: NSObject(), screenID: 3, name: "cover", type: 1)
    for ports in [[auxiliary, main, cover], [main, auxiliary, cover]] {
      #expect(SimulatorLiveDevice.screen(named: "primary", in: ports)?.screenID == 1)
      #expect(SimulatorLiveDevice.screen(named: "cover", in: ports)?.screenID == 3)
    }
  }

  @Test func simulatorScreenPropertiesCanOmitOptionalSelectors() {
    let properties = NSObject()
    #expect(SimulatorRuntime.object(properties, "deviceName") == nil)
    #expect(SimulatorRuntime.uint64(properties, "screenType") == 0)
    #expect(SimulatorRuntime.uint32(properties, "screenID") == 0)
  }

  @Test @MainActor func simulatorRequestsUseTheSimulatorHostWithoutStartingDesktopCapture() async throws {
    let key = Curve25519.Signing.PrivateKey()
    let signer = ScreenSharingStartSigner(key: key.publicKey.rawRepresentation.hexEncoded) {
      try key.signature(for: $0)
    }
    var opened: [String] = []
    var dependencies = SimulatorStreamHostDependencies.live
    dependencies.openDevice = { id in
      opened.append(id)
      throw CancellationError()
    }
    dependencies.isLoaded = { true }
    dependencies.isBooted = { _ in true }
    dependencies.offersV2 = { true }
    dependencies.hostKey = { String(repeating: "a", count: 64) }
    let host = SimulatorStreamHost(dependencies: dependencies)
    defer { host.shutdown() }
    let udid = UUID().uuidString
    let target = "simulator:" + udid
    var request = ServerScreenSharingRequest(
      operation: .capabilities, workspaceId: UUID(), paneId: UUID(), viewerId: UUID(), displayId: target)
    request.app = .init(key: signer.key, name: "Viewer")
    let offer = await host.handle(request)
    #expect(offer.displays.map(\.id) == [target])
    let challenge = try #require(offer.challenge)
    var start = ServerScreenSharingRequest(
      operation: .start, workspaceId: request.workspaceId, paneId: request.paneId, viewerId: request.viewerId,
      displayId: target)
    start.app = request.app
    start.engine = "v2"
    start.intent = .attach
    start.media = .init(endpointId: signer.key, relayUrl: nil, directAddrs: [])
    _ = await host.handle(start)
    #expect(opened.isEmpty)
    start.proof = try .init(of: start, answering: challenge, signer: signer)
    _ = await host.handle(start)
    _ = await host.handle(start)
    #expect(opened == [udid])
    #expect(offer.abilities == ["app-sessions"])
    #expect(host.sessionCount == 0)
  }
}
