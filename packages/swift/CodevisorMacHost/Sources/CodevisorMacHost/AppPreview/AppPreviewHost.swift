import CodevisorClient
import CoreGraphics
import Foundation
import ScreenSharing
import ScreenSharingV2

enum AppPreviewTarget {
  static let prefix = "computer-use:"

  static func sessionID(from displayId: String?) -> String? {
    guard let displayId, displayId.hasPrefix(prefix) else { return nil }
    let id = String(displayId.dropFirst(prefix.count))
    return UUID(uuidString: id) == nil ? nil : id.lowercased()
  }
}

@MainActor
final class AppPreviewHost {
  static let maximumSessions = 4
  static let lifetime: TimeInterval = 25

  private typealias Owner = ScreenSharingStreamOwner

  private final class Session: ScreenSharingStreamSession {
    let sessionID: String
    let peer: AppPreviewPeer
    let attempt: UUID
    let token: String?
    var viewer: UUID?
    var state = "connecting"
    var expiresAt: TimeInterval

    init(sessionID: String, peer: AppPreviewPeer, attempt: UUID, token: String?, expiresAt: TimeInterval) {
      self.sessionID = sessionID; self.peer = peer; self.attempt = attempt; self.token = token;
      self.expiresAt = expiresAt
    }
  }

  private let previews: AppPreviews
  private let identity = ScreenSharingStreamIdentity()
  private let hosting: ScreenSharingHostActivity.Claim
  private var sessions: [Owner: Session] = [:] { didSet { hosting.isHosting = !sessions.isEmpty } }
  private var watchdog: Task<Void, Never>?
  private var isShutdown = false

  private var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

  init(previews: AppPreviews = .shared) {
    self.previews = previews
    hosting = ScreenSharingHostActivity.shared.claim()
    previews.onChange = { [weak self] in self?.activityChanged() }
  }

  func handle(_ request: ServerScreenSharingRequest) async -> ServerScreenSharingReply {
    await identity.describing(await respond(to: request), for: request)
  }

  private func respond(to request: ServerScreenSharingRequest) async -> ServerScreenSharingReply {
    guard !isShutdown else { return .init(status: "stopped") }
    guard request.version == 1 else { return Self.updateNeeded }
    if let refusal = identity.refusal(toIdentify: request) { return refusal }
    guard let sessionID = AppPreviewTarget.sessionID(from: request.displayId) else {
      return .init(status: "failed", message: "Invalid live view target.")
    }

    expireSessions()
    switch request.operation {
    case .capabilities: return capabilities(request, sessionID: sessionID)
    case .stop: return stop(request)
    case .setScale: return .init(status: "unsupported", message: "A live view's scale can't be set.")
    case .heartbeat: return heartbeat(request, sessionID: sessionID)
    case .start: return await admit(request, sessionID: sessionID)
    case .restart: return ScreenSharingStreamIdentity.updateNeeded
    }
  }

  private func stop(_ request: ServerScreenSharingRequest) -> ServerScreenSharingReply {
    if let owner = identity.owner(stoppedBy: request, among: sessions), let session = sessions[owner] {
      end(owner: owner, session: session)
    }
    return .init(status: "stopped")
  }

  private func heartbeat(_ request: ServerScreenSharingRequest, sessionID: String) -> ServerScreenSharingReply {
    guard let owner = identity.owner(heartbeating: request, among: sessions), let session = sessions[owner],
      session.sessionID == sessionID
    else {
      return identity.ending(for: request)
        ?? .init(status: "stopped", message: "The live view ended on the host Mac.")
    }
    guard let control = previews.control(sessionID) else {
      end(owner: owner, session: session)
      return Self.stoppedControlling
    }

    session.expiresAt = now + Self.lifetime
    var reply = ServerScreenSharingReply(status: session.state, message: previews.notice(sessionID))
    reply.displays = [display(control, sessionID: sessionID, target: request.displayId ?? "")]
    return reply
  }

  private func admit(_ request: ServerScreenSharingRequest, sessionID: String) async -> ServerScreenSharingReply {
    if let refusal = await identity.refusal(toStart: request) { return refusal }

    guard let owner = identity.begin(request, target: sessionID) else {
      return ScreenSharingStreamIdentity.updateNeeded
    }
    defer { identity.finish(request, as: owner) }
    return await start(request, owner: owner, sessionID: sessionID)
  }

  private func capabilities(_ request: ServerScreenSharingRequest, sessionID: String) -> ServerScreenSharingReply {
    guard CGPreflightScreenCaptureAccess() else { return Self.permissionRequired }
    guard let control = previews.control(sessionID) else { return Self.notControlling }
    var reply = ServerScreenSharingReply(
      status: "available", displays: [display(control, sessionID: sessionID, target: request.displayId ?? "")])
    if ScreenSharingStreamIdentity.offersV2 { reply.engines = [ScreenSharingEngine.v2.rawValue] }
    return reply
  }

  private func start(
    _ request: ServerScreenSharingRequest, owner: Owner, sessionID: String
  ) async -> ServerScreenSharingReply {
    if let old = sessions[owner] { end(owner: owner, session: old) }
    guard sessions.count < Self.maximumSessions else {
      return .init(status: "busy", message: "Too many viewers are watching this agent.")
    }
    guard CGPreflightScreenCaptureAccess() else { return Self.permissionRequired }
    guard let media = ScreenSharingStreamMedia(request) else {
      return .init(status: "failed", message: "Invalid live view request.")
    }
    guard previews.control(sessionID) != nil else { return Self.notControlling }
    do {
      let peer = try AppPreviewPeer(
        size: previews.size(sessionID), viewerEndpointId: media.viewerEndpointId, chroma: request.chroma)
      let session = Session(
        sessionID: sessionID, peer: peer, attempt: request.viewerId,
        token: identity.token(for: owner), expiresAt: now + Self.lifetime)
      return try await connect(session, owner: owner)
    } catch { return ScreenSharingHostFailure(error).reply(status: "failed") }
  }

  private func connect(_ session: Session, owner: Owner) async throws -> ServerScreenSharingReply {
    let peer = session.peer
    sessions[owner] = session
    peer.onConnectionChanged = { [weak self, weak session] state in
      guard let self, let session, self.sessions[owner] === session else { return }
      if state == "connected" {
        session.state = "viewing"
      } else if ["disconnected", "failed", "closed"].contains(state) {
        session.state = "reconnecting"
      }
    }
    startWatchdog()
    do {
      let grant = try await peer.start { [weak self, weak session] _ in
        guard let self, let session, self.sessions[owner] === session else { return }
        self.end(owner: owner, session: session)
      }
      guard !isShutdown, sessions[owner] === session else { throw CancellationError() }
      guard let viewer = previews.watch(session.sessionID, with: peer) else {
        end(owner: owner, session: session)
        return Self.notControlling
      }
      session.viewer = viewer
      return .connecting(grant, message: previews.notice(session.sessionID), session: session.token)
    } catch {
      if sessions[owner] === session { end(owner: owner, session: session) } else { peer.close() }
      throw error
    }
  }

  private func activityChanged() {
    for (owner, session) in sessions where previews.control(session.sessionID) == nil {
      identity.remember(session, endedWith: Self.stoppedControlling)
      end(owner: owner, session: session)
    }
  }

  func shutdown() {
    isShutdown = true
    for (owner, session) in sessions { end(owner: owner, session: session) }
    watchdog?.cancel()
    watchdog = nil
  }

  private func display(
    _ control: AppPreviews.Control, sessionID: String, target: String
  ) -> ServerScreenSharingDisplay {
    let size = previews.size(sessionID)
    return .init(id: target, name: control.app, width: Int(size.width), height: Int(size.height))
  }

  private func end(owner: Owner, session: Session) {
    guard sessions[owner] === session else { return }
    sessions.removeValue(forKey: owner)
    if let viewer = session.viewer { previews.leave(session.sessionID, viewer) }
    session.viewer = nil
    session.peer.onConnectionChanged = nil
    session.peer.close()
    if sessions.isEmpty {
      watchdog?.cancel()
      watchdog = nil
    }
  }

  private func expireSessions() {
    let now = now
    for (owner, session) in sessions where now >= session.expiresAt {
      end(owner: owner, session: session)
    }
  }

  private func startWatchdog() {
    guard watchdog == nil else { return }
    watchdog = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(1))
        guard let self, !Task.isCancelled else { return }
        self.expireSessions()
      }
    }
  }

  private static let permissionRequired = ScreenSharingHostRefusal.permissionMissing.reply
  private static let notControlling = reply(
    "unavailable", "The agent is not controlling an app right now.", .nothingToView)
  private static let stoppedControlling = reply(
    "stopped", "The agent stopped controlling the app.", .nothingToView)
  private static let updateNeeded = reply("unavailable", "Update Codevisor to use the live view.", .updateNeeded)

  private static func reply(
    _ status: String, _ message: String, _ reason: ServerScreenSharingReason
  ) -> ServerScreenSharingReply {
    var reply = ServerScreenSharingReply(status: status, message: message)
    reply.reason = reason
    return reply
  }
}
