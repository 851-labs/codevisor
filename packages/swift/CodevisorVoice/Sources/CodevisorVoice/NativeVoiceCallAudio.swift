import AVFoundation
import CodevisorCore
import Foundation
@preconcurrency import WebRTC

@MainActor
public final class NativeVoiceCallAudio: VoiceCallAudio {
  private static let factory = RTCPeerConnectionFactory()
  private static let noConstraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
  private static let longestGathering: Duration = .seconds(1)
  private static let longestConnecting: Duration = .seconds(10)

  public var onEnded: (@MainActor (String?) -> Void)?
  public var onLevel: (@MainActor (VoiceCallLevel) -> Void)?

  private let gathered = VoiceCallMilestone()
  private let connected = VoiceCallMilestone()
  private let meter = VoiceCallLevelMeter()
  private var events: VoiceCallPeerEvents?
  private var peer: RTCPeerConnection?
  private var channel: RTCDataChannel?
  private var microphone: RTCAudioTrack?
  private var isLive = false
  private var isHungUp = false

  public init() {}

  public func offer() async throws -> String {
    try await Self.openMicrophone()
    try continueUnlessHungUp()

    let peer = try openPeer()
    listen(on: peer)
    try await describe(peer)
    try continueUnlessHungUp()

    guard let sdp = peer.localDescription?.sdp else { throw VoiceCallAudioError.notReady }
    return sdp
  }

  public func accept(answer: String) async throws {
    guard let peer else { throw VoiceCallAudioError.notReady }

    do {
      try await peer.setRemoteDescription(RTCSessionDescription(type: .answer, sdp: answer))
    } catch {
      throw VoiceCallAudioError.failed(error.localizedDescription)
    }
    guard await connected.wasReached(within: Self.longestConnecting) else { throw VoiceCallAudioError.notConnected }
    isLive = true
    meter.start(on: peer) { [weak self] in self?.onLevel?($0) }
  }

  public func setMuted(_ isMuted: Bool) {
    microphone?.isEnabled = !isMuted
  }

  public func hangUp() {
    isHungUp = true
    isLive = false
    meter.stop()
    gathered.settle(false)
    connected.settle(false)
    channel?.close()
    peer?.close()
    channel = nil
    peer = nil
    microphone = nil
    events = nil
  }

  private static func openMicrophone() async throws {
    guard AVCaptureDevice.default(for: .audio) != nil else { throw VoiceCallAudioError.noMicrophone }
    guard await AVCaptureDevice.requestAccess(for: .audio) else { throw VoiceCallAudioError.microphoneDenied }
  }

  private func continueUnlessHungUp() throws {
    if isHungUp { throw VoiceCallAudioError.notReady }
  }

  private func openPeer() throws -> RTCPeerConnection {
    VoiceCallAudioRoute.prepare()
    let events = VoiceCallPeerEvents { [weak self] event in
      Task { @MainActor in self?.handle(event) }
    }
    let configuration = RTCConfiguration()
    configuration.sdpSemantics = .unifiedPlan
    guard
      let peer = Self.factory.peerConnection(with: configuration, constraints: Self.noConstraints, delegate: events)
    else { throw VoiceCallAudioError.notReady }

    self.events = events
    self.peer = peer
    return peer
  }

  private func listen(on peer: RTCPeerConnection) {
    let track = Self.factory.audioTrack(
      with: Self.factory.audioSource(with: Self.noConstraints), trackId: "microphone")
    peer.add(track, streamIds: ["voice"])
    microphone = track
    channel = peer.dataChannel(forLabel: "oai-events", configuration: RTCDataChannelConfiguration())
    channel?.delegate = events
  }

  private func describe(_ peer: RTCPeerConnection) async throws {
    do {
      try await peer.setLocalDescription(try await peer.offer(for: Self.noConstraints))
    } catch {
      throw VoiceCallAudioError.failed(error.localizedDescription)
    }
    _ = await gathered.wasReached(within: Self.longestGathering)
  }

  private func handle(_ event: VoiceCallPeerEvent) {
    switch event {
    case .gathered:
      gathered.settle(true)
    case .connected:
      connected.settle(true)
    case .failed:
      connected.settle(false)
      if isLive { onEnded?("The call's connection was lost.") }
    case let .message(data):
      if let reason = VoiceCallClosedReason.closing(data) { onEnded?(reason) }
    }
  }
}
