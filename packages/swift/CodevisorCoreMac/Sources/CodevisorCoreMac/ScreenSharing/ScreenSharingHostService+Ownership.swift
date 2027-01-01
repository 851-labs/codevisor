import CodevisorClient
import Foundation

extension ScreenSharingHostService {
  typealias Owner = ScreenSharingHostLease.Owner

  static let realDisplayWait = (interval: Duration.milliseconds(100), limit: Duration.seconds(3))
  static let endpointUnavailable = "This Mac's screen-sharing endpoint isn't available."

  var inUse: ServerScreenSharingReply { ScreenSharingHostRefusal.inUse(by: current?.owner.name).reply }

  func describingSession(
    _ reply: ServerScreenSharingReply, for request: ServerScreenSharingRequest
  ) -> ServerScreenSharingReply {
    var reply = reply
    reply.abilities = [
      ServerScreenSharingReply.appSessions, ServerScreenSharingReply.displaySwitch,
      ServerScreenSharingReply.videoCodecs,
    ]
    guard let current, ["connecting", "viewing"].contains(reply.status) else {
      return reply
    }

    let isGrantedStart = reply.media != nil && startsAppSession(request) && current.owner == Owner(request)
    guard isGrantedStart || request.session.map(current.hasToken) == true else { return reply }

    reply.display = current.display
    reply.displays = current.displays
    if isGrantedStart { reply.session = current.sessionToken }
    return reply
  }

  func refusalBeforeRegistering(_ request: ServerScreenSharingRequest) async -> ServerScreenSharingReply? {
    guard startsAppSession(request) else { return nil }
    guard provesItsKey(request) else { return await proofRejected() }

    return refusalBeforeStarting(request)
  }

  func displayWoke() {
    if lastEnd?.ending == .displayAsleep { lastEnd = nil }
  }

  private func refusalBeforeStarting(_ request: ServerScreenSharingRequest) -> ServerScreenSharingReply? {
    guard let owner = Owner(request), request.intent != .open else { return nil }

    if let lastEnd, lastEnd.owner == owner, lastEnd.ending.waitsForAnOpen { return lastEnd.ending.reply }
    if let holder = displacer(of: owner) { return ScreenSharingHostRefusal.inUse(by: holder.name).reply }
    return nil
  }

  func sessionlessReply(to request: ServerScreenSharingRequest) -> ServerScreenSharingReply {
    let owner = formerOwner(request)
    if let owner, let lastEnd, lastEnd.owner == owner { return lastEnd.ending.reply }
    if let holder = owner.flatMap({ displacer(of: $0) }) {
      return ScreenSharingHostEnding.takenOver(by: holder.name).reply
    }
    return .init(status: "stopped", message: "Screen sharing ended on the host Mac.")
  }

  func displace(
    _ old: ScreenSharingHostSession, by owner: Owner, for request: ServerScreenSharingRequest, attempt: UUID
  ) async -> ServerScreenSharingReply? {
    switch owner.admission(against: old.owner, intent: request.intent) {
    case .refused: return inUse
    case .replacesOwn: await end(old)
    case .takesOver:
      takeovers[attempt] = old.owner
      if let refusal = await takeoverRefusal(request) { return refusal }
      guard !isShutdown, pendingStarts[attempt] != nil else { return .init(status: "stopped") }
      guard current === old else { return nil }

      displaced = (old.owner, owner)
      await end(old)
    }
    return nil
  }

  func displaysToShare() async throws -> [Display] {
    var available = try await enumerateDisplays()
    let deadline = ContinuousClock.now + Self.realDisplayWait.limit
    while logicalDisplays.hasOnlyHostVirtual(available), ContinuousClock.now < deadline {
      try await Task.sleep(for: Self.realDisplayWait.interval)
      available = try await enumerateDisplays()
    }
    return available
  }

  func forgetDisplacement(endedBy session: ScreenSharingHostSession) {
    guard displaced?.by == session.owner, !pendingStarts.values.contains(session.owner) else { return }

    displaced = nil
  }

  private func displacer(of owner: Owner) -> Owner? {
    guard let displaced, displaced.owner == owner else { return nil }

    let holdsOrIsStarting = current?.owner == displaced.by || pendingStarts.values.contains(displaced.by)
    return holdsOrIsStarting ? displaced.by : nil
  }

  private func takeoverRefusal(_ request: ServerScreenSharingRequest) async -> ServerScreenSharingReply? {
    guard startMedia(request) != nil else { return .init(status: "failed", message: "Invalid Screen Sharing request.") }
    guard captureAccess() else { return ScreenSharingHostRefusal.permissionMissing.reply }
    guard mediaEndpoint.isAvailable, await mediaEndpointHandle() != nil else {
      return .init(status: "failed", message: Self.endpointUnavailable)
    }

    do {
      return try await enumerateDisplays().isEmpty ? ScreenSharingHostRefusal.noDisplay.reply : nil
    } catch { return failed("Display listing", error, status: "failed") }
  }

  func failed(_ step: String, _ error: any Error, status: String) -> ServerScreenSharingReply {
    let failure = ScreenSharingHostFailure(error)
    Self.logger.error(
      "\(step, privacy: .public) \(failure.isRefusedCapture ? "refused" : "failed", privacy: .public) (\(failure.code, privacy: .public)): \(error.localizedDescription, privacy: .public)"
    )
    return failure.reply(status: status)
  }
}
