import Foundation
import Observation

@MainActor
@Observable
public final class VoiceCallCenter {
  public private(set) var call: VoiceCall?
  public private(set) var failure: VoiceCallFailure?
  public let levels = VoiceCallLevels()
  @ObservationIgnored public var makeAudio: (@MainActor () -> any VoiceCallAudio)?
  @ObservationIgnored private let machines: MachineController
  @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void
  @ObservationIgnored private let now: @Sendable () -> Date
  @ObservationIgnored private var line: VoiceCallLine?

  public init(
    machines: MachineController,
    sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
    now: @escaping @Sendable () -> Date = { Date() }
  ) {
    self.machines = machines
    self.sleep = sleep
    self.now = now
  }

  public var status: VoiceCallStatus? {
    call.map { VoiceCallStatus(call: $0, isBotSpeaking: levels.isBotSpeaking) }
  }

  public func activeCall(with bot: Bot) -> VoiceCall? {
    guard let call, call.botSessionId == bot.sessionId else { return nil }
    return call
  }

  public func failureMessage(with bot: Bot) -> String? {
    guard let failure, failure.botSessionId == bot.sessionId else { return nil }
    return failure.message
  }

  public func start(with bot: Bot) async {
    end()
    failure = nil
    guard let audio = makeAudio?() else {
      failure = VoiceCallFailure(botSessionId: bot.sessionId, message: "Calls aren't available on this device yet.")
      return
    }
    let line = VoiceCallLine(audio: audio, client: machines.client(for: bot.serverId))
    self.line = line
    call = VoiceCall(serverId: bot.serverId, botSessionId: bot.sessionId, botName: bot.name)
    audio.onEnded = { [weak self, weak line] reason in
      guard let self, let line, self.line === line else { return }
      self.finish(line, failure: reason)
    }
    audio.onLevel = { [weak self, weak line] level in
      guard let self, let line, self.line === line else { return }
      self.levels.take(level)
    }

    do {
      try await connect(line, to: bot)
    } catch {
      guard self.line === line else { return }
      finish(line, failure: error.localizedDescription)
    }
  }

  public func end() {
    guard let line else { return }
    finish(line, failure: nil)
  }

  public func toggleMute() {
    guard let line, var current = call else { return }
    current.isMuted.toggle()
    line.audio.setMuted(current.isMuted)
    call = current
  }

  public func dismissFailure() {
    failure = nil
  }

  private func connect(_ line: VoiceCallLine, to bot: Bot) async throws {
    let offer = try await line.audio.offer()
    guard self.line === line else { return }

    let request = ServerStartVoiceCallRequest(sessionId: bot.sessionId.uuidString, sdp: offer)
    let started = try await ServerConnectionLoss.retryingInterruptions(sleep: sleep) {
      try await line.client.startVoiceCall(request)
    }
    line.callId = started.id
    guard self.line === line else { return line.hangUpOnServer() }

    try await line.audio.accept(answer: started.sdp)
    guard self.line === line else { return }
    call?.phase = .live
    call?.liveSince = now()
  }

  private func finish(_ line: VoiceCallLine, failure reason: String?) {
    line.audio.onEnded = nil
    line.audio.onLevel = nil
    line.audio.hangUp()
    line.hangUpOnServer()
    guard self.line === line else { return }

    if let reason, let ended = call {
      failure = VoiceCallFailure(botSessionId: ended.botSessionId, message: reason)
    }
    self.line = nil
    call = nil
    levels.reset()
  }
}
