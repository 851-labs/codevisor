import Foundation
import Testing
@testable import ScreenSharing

@MainActor
@Suite(.timeLimit(.minutes(1)))
struct VNCAudioTests {
  @Test("VNC audio uses the viewer subscription and delivers complete Opus packets only")
  func subscribesAndReceives() async throws {
    let channel = VNCClipboardRelayTests.FakeChannel()
    let translator = VNCInputTranslator(width: 100, height: 100, keys: VNCKeyTranslator { _, _ in nil })
    let emulator = VNCHostEmulator(translator: translator, leaseChannel: channel) { _ in }
    defer { emulator.close() }
    let audio = emulator.makeAudioChannel()
    let (received, incoming) = AsyncStream<ScreenSharingAudioMessage>.makeStream()
    audio.onMessage = { incoming.yield($0) }
    var sends = channel.sends.makeAsyncIterator()
    var packets = received.makeAsyncIterator()
    #expect(audio.send(.subscribe))
    #expect(await sends.next() == "audio:subscribe")

    var packet = ScreenSharingAudioPacket(sequence: 1, timestampNs: 500, frames: 0, payload: Data([0xf8, 0xff, 0xfe]))
    channel.onControlText?("audio:malformed")
    channel.onControlText?("audio:" + ScreenSharingAudioMessage.subscribe.encoded().base64EncodedString())
    channel.onControlText?("audio:" + ScreenSharingAudioMessage.packet(packet).encoded().base64EncodedString())
    packet.frames = 960
    channel.onControlText?("audio:" + ScreenSharingAudioMessage.packet(packet).encoded().base64EncodedString())
    #expect(await packets.next() == .packet(packet))
    #expect(audio.send(.unsubscribe))
    #expect(await sends.next() == "audio:unsubscribe")
  }
}
