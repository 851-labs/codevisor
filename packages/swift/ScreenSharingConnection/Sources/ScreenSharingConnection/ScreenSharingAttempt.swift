import CodevisorClient
import Foundation
import OSLog
import ScreenSharing
import ScreenSharingV2

@MainActor
final class ScreenSharingAttempt {
  struct Plan {
    var intent: ServerScreenSharingRequest.Intent
    var wantedDisplayId: @MainActor () -> String?
    var returnToDisplayId: @MainActor () -> String? = { nil }
  }

  enum Report {
    case transport(ScreenSharingTransportEvent)
    case unavailable([ServerScreenSharingUnavailableDisplay])
    case switchesDisplayByReconnecting(Bool)
    case takingLong
    case firstFrameDecoded
  }

  private static let logger = Logger(subsystem: "com.851labs.Codevisor", category: "ScreenSharing")

  private let machine: ScreenSharingMachine
  private let host: ScreenSharingHostRequests
  private let clock: ScreenSharingConnectionClock
  private let plan: Plan
  private let report: @MainActor (Report) -> Void
  private let frameTap = UUID()
  private var times: ScreenSharingConnectTimes
  private var transport: (any ScreenSharingTransport)?
  private var session: (any ScreenSharingViewingSession)?
  private var decoded: ScreenSharingFrameMailbox?
  private var opening: ScreenSharingTransportEvent?
  private var deadline: ScreenSharingAttemptDeadline?
  private var notice: String?
  private var sawFrame = false
  private var isClosed = false

  init(
    machine: ScreenSharingMachine, host: ScreenSharingHostRequests, clock: ScreenSharingConnectionClock, plan: Plan,
    report: @escaping @MainActor (Report) -> Void
  ) {
    self.machine = machine
    self.host = host
    self.clock = clock
    self.plan = plan
    self.report = report
    times = ScreenSharingConnectTimes(at: clock.now())
  }

  func run() async -> ScreenSharingAttemptEnd? {
    let deadline = ScreenSharingAttemptDeadline(
      clock: clock, heartbeatInterval: machine.heartbeatInterval,
      isLinkReconnecting: { [host] in host.isLinkReconnecting },
      isHostRestartingCapture: { [weak self] in self?.notice != nil },
      onHint: { [weak self] in self?.hint() })
    self.deadline = deadline
    do {
      let end = try await ScreenSharingRace.value(
        of: { [self] in try await self.work() }, before: { try await deadline.pass() })
      return Task.isCancelled ? nil : end ?? gaveUp()
    } catch {
      return nil
    }
  }

  func switchDisplay(to displayId: String) -> Bool {
    transport?.switchDisplay(to: displayId) ?? false
  }

  func close() {
    isClosed = true
    deadline?.meet()
    stopWatchingFrames()
    transport?.close()
    transport = nil
    session = nil
  }

  private func work() async throws -> ScreenSharingAttemptEnd {
    do {
      if let end = try await host.whyItEnded() { return end }
      try checkOpen()
      let capabilities = try await host.capabilities { report(.unavailable($0.base.unavailable ?? [])) }
      try checkOpen()
      let transport = try makeTransport(for: capabilities)
      self.transport = transport
      report(.switchesDisplayByReconnecting(transport.switchesDisplayByReconnecting))
      try await transport.open { [weak self] in self?.handle($0) }
      guard let end = await transport.monitor() else { throw CancellationError() }

      return end
    } catch let end as ScreenSharingAttemptEnd {
      return end
    } catch {
      guard !isClosed, !Task.isCancelled else { throw CancellationError() }

      Self.logger.error("Attempt failed at \(self.times.stage.rawValue, privacy: .public): \(error, privacy: .public)")
      return .dropped(Self.reason(for: error))
    }
  }

  private func checkOpen() throws {
    if isClosed || Task.isCancelled { throw CancellationError() }
  }

  private func makeTransport(for capabilities: ScreenSharingHostReply) throws -> any ScreenSharingTransport {
    let displays = capabilities.base.displays
    report(.transport(.sharing(display: nil, displays: displays)))

    if capabilities.base.provider == "vnc", let makeVNC = machine.makeVNCTransport {
      if let target = machine.target, !capabilities.offersVNCPreview(for: target) {
        throw ScreenSharingAttemptEnd.refused(.unsupportedOnThisDevice)
      }
      let wanted = plan.wantedDisplayId()
      let before = plan.returnToDisplayId()
      let offered = displays.first { $0.id == wanted } ?? displays.first { $0.id == before }
      guard let display = offered ?? displays.first else {
        throw ScreenSharingAttemptEnd.refused(.noDisplay)
      }

      opening = .sharing(display: display, displays: displays)
      return makeVNC(
        display.id,
        .init(
          arbitratedByServer: capabilities.base.controlLease == true, viewOnly: machine.target != nil,
          resizesDesktop: display.id != "vnc:screen",
          supportsAudio: capabilities.base.abilities?.contains("vnc-audio-v1") == true))
    }
    guard capabilities.base.provider != "vnc" else { throw ScreenSharingAttemptEnd.refused(.unsupportedOnThisDevice) }
    guard capabilities.offersV2, capabilities.appChallenge != nil else {
      throw ScreenSharingAttemptEnd.dropped(.networkBlocked)
    }

    return ScreenSharingMediaSessionTransport(
      host: host, machine: machine, clock: clock,
      plan: .init(capabilities: capabilities, intent: plan.intent, preferredDisplayId: plan.wantedDisplayId()))
  }

  private func handle(_ event: ScreenSharingTransportEvent) {
    switch event {
    case .entered(let stage):
      guard !sawFrame, stage != times.stage else { return }

      times.enter(stage, at: clock.now())
    case .opened(let session):
      watchFrames(of: session)
      if let opening { report(.transport(opening)) }
    case .notice(let notice):
      self.notice = notice
    case .sharing, .displaySwitch:
      break
    }
    report(.transport(event))
  }

  private func watchFrames(of session: any ScreenSharingViewingSession) {
    self.session = session
    session.frames.retainsLatest = true
    let decoded = session.frames.tap(frameTap)
    self.decoded = decoded
    decoded.onFrameAvailable { [weak self] in
      Task { @MainActor in self?.decodedFrame() }
    }
  }

  private func stopWatchingFrames() {
    decoded?.onFrameAvailable(nil)
    decoded = nil
    session?.frames.untap(frameTap)
  }

  private func decodedFrame() {
    guard !sawFrame, session != nil else { return }

    sawFrame = true
    deadline?.meet()
    stopWatchingFrames()
    let summary = times.summary(at: clock.now())
    session?.metrics.label("connectTime", summary)
    Self.logger.notice("First frame decoded in \(summary, privacy: .public)")
    report(.firstFrameDecoded)
  }

  private func hint() {
    guard !sawFrame else { return }

    report(.takingLong)
  }

  private func gaveUp() -> ScreenSharingAttemptEnd {
    let stage = times.stage
    Self.logger.error(
      "Gave up at \(stage.rawValue, privacy: .public) after \(self.times.summary(at: self.clock.now()), privacy: .public)"
    )
    return .dropped(.timedOut(at: stage))
  }

  private static func reason(for error: any Error) -> ScreenSharingFailureReason {
    if ServerConnectionLoss.isConnectionLoss(error) || isTaskCancellation(error) { return .cantReach }

    return .unclassified(message: serverErrorMessage(error))
  }
}
