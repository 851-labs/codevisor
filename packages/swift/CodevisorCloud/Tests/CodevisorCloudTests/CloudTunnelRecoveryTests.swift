import CodevisorNet
import CodevisorTestSupport
import Testing

@testable import CodevisorCloud

struct CloudTunnelRecoveryTests {
  private final class Handle: NetEndpointHandle, @unchecked Sendable {
    let closing = TestSignal()
    let release = TestSignal()
    let closed = TestSignal()

    override func endpointId() -> String { "test" }

    override func close() async {
      closing.signal()
      await release.wait()
      closed.signal()
    }
  }

  @Test("Reconnecting can use a new tunnel while the old connection is still draining")
  func stalledClose() async {
    let clock = TestClock()
    let old = Handle(noHandle: .init())
    let fresh = Handle(noHandle: .init())
    let binds = TestSignal()
    let tunnel = CloudTunnelEndpoint(
      credentialStore: InMemoryCloudCredentialStore(),
      bindEndpoint: { _ in
        binds.signal()
        return binds.value == 1 ? old : fresh
      },
      sleep: { try? await clock.sleep(for: $0) })
    await tunnel.configure(.init(relays: [], enabled: true))
    #expect(await tunnel.endpoint() === old)

    await tunnel.rebuild()
    await old.closing.wait()
    await clock.waitForSleep(.seconds(1))
    clock.advance(by: .milliseconds(999))
    #expect(binds.value == 1)
    clock.advance(by: .milliseconds(1))
    #expect(await tunnel.endpoint() === fresh)
    #expect(old.closed.value == 0)

    old.release.signal()
    await old.closed.wait()
    #expect(await tunnel.endpoint() === fresh)
    fresh.release.signal()
    await tunnel.shutdown()
    #expect(old.closing.value == 1)
    #expect(fresh.closed.value == 1)
  }

  @Test("A bind that finishes after its deadline is closed and cannot take over the replacement")
  func stalledBind() async {
    let clock = TestClock()
    let late = Handle(noHandle: .init())
    let fresh = Handle(noHandle: .init())
    let binds = TestSignal()
    let releaseBind = TestSignal()
    let tunnel = CloudTunnelEndpoint(
      credentialStore: InMemoryCloudCredentialStore(),
      bindEndpoint: { _ in
        binds.signal()
        guard binds.value == 1 else { return fresh }
        await releaseBind.wait()
        return late
      },
      sleep: { try? await clock.sleep(for: $0) })
    await tunnel.configure(.init(relays: [], enabled: true))
    let opening = Task { await tunnel.endpoint() }
    await binds.wait()
    await clock.waitForSleep(.seconds(3))
    clock.advance(by: .milliseconds(2999))
    #expect(binds.value == 1)
    clock.advance(by: .milliseconds(1))
    #expect(await opening.value === fresh)

    late.release.signal()
    releaseBind.signal()
    await late.closed.wait()
    #expect(await tunnel.endpoint() === fresh)
    fresh.release.signal()
    await tunnel.shutdown()
    #expect(late.closing.value == 1)
    #expect(fresh.closed.value == 1)
  }

  @Test("A screen share waiting for a direct tunnel follows the cloud replacement when sign-in wins")
  func supersededBind() async {
    let clock = TestClock()
    let direct = Handle(noHandle: .init())
    let cloud = Handle(noHandle: .init())
    let starting = TestSignal()
    let resume = TestSignal()
    let tunnel = CloudTunnelEndpoint(
      credentialStore: InMemoryCloudCredentialStore(),
      bindEndpoint: { config in
        guard config.pathPolicy == "direct-only" else { return cloud }
        starting.signal()
        await resume.wait()
        return direct
      },
      sleep: { try? await clock.sleep(for: $0) })
    await tunnel.configure(.init(relays: [], enabled: false))
    let viewer = Task { await tunnel.screenSharingEndpoint() }
    await starting.wait()
    await tunnel.configure(.init(relays: [], enabled: true))
    await clock.waitForSleep(.seconds(1))
    clock.advance(by: .seconds(1))
    #expect(await tunnel.endpoint() === cloud)

    direct.release.signal()
    resume.signal()
    await direct.closed.wait()
    #expect(await viewer.value === cloud)
    cloud.release.signal()
    await tunnel.shutdown()
  }
}
