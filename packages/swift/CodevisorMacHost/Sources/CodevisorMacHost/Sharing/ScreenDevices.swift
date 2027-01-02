import AppKit
import CodevisorClient
import ScreenSharing
import ScreenSharingV2

@MainActor
final class ScreenDevices {
  static let shared = ScreenDevices()
  private var challenges = ScreenSharingHostChallenges()
  private var current: ScreenBroadcast?
  private let endings = ScreenCaptureEndings()
  private var inspecting: [UInt64: Task<Void, Never>] = [:]

  struct Request: Decodable { let request: ServerScreenSharingRequest }
  struct Start: Decodable {
    let display: ServerScreenSharingDisplay
    let viewer: ServerScreenSharingApp
    let codec: String
    let chroma: String?
  }

  func receive(_ op: UInt64, _ ticket: UInt64, _ data: Data) {
    switch op {
    case 201:
      inspecting[ticket] = Task {
        defer { inspecting[ticket] = nil }
        let event = await inspect(ticket, data)
        if !Task.isCancelled { ScreenEvents.send(event) }
      }
    case 202:
      do {
        let start = try JSONDecoder().decode(Start.self, from: data)
        guard current == nil else { throw CancellationError() }
        let broadcast = try ScreenBroadcast(ticket: ticket, start: start, endings: endings)
        current = broadcast
        broadcast.listen()
      } catch { ScreenEvents.send(.init(ticket: ticket, kind: "failed")) }
    case 203:
      guard current?.ticket == ticket else { return }
      current?.stop()
      current = nil
    case 204:
      StreamRequests.shared.receive(op, ticket, data)
      for task in inspecting.values { task.cancel() }
      inspecting.removeAll()
      challenges = ScreenSharingHostChallenges()
      current?.stop()
      current = nil
    case 205: inspecting[ticket]?.cancel()
    case 206 where current?.ticket == ticket: current?.show()
    case 207 where current?.ticket == ticket: current?.input?.request(data)
    case 208 where current?.ticket == ticket: current?.indicator.setControlling(data.first == 49)
    case 209 where current?.ticket == ticket:
      if let display = try? JSONDecoder().decode(ServerScreenSharingDisplay.self, from: data) {
        current?.change(to: display)
      }
    case 210 where current?.ticket == ticket:
      current?.indicator.setDisplay(String(decoding: data, as: UTF8.self))
      current?.indicator.setControlling(false)
    case 211: StreamRequests.shared.receive(op, ticket, data)
    default: break
    }
  }

  private func inspect(_ ticket: UInt64, _ data: Data) async -> ScreenEvent {
    guard let request = try? JSONDecoder().decode(Request.self, from: data).request,
      let app = request.app, let key = ScreenConnection.key
    else { return .init(ticket: ticket, kind: "failed") }
    let now = ProcessInfo.processInfo.systemUptime
    var event = ScreenEvent(ticket: ticket, kind: "ready")
    if request.operation == .start {
      guard request.engine == "v2", app.key == request.media?.endpointId,
        challenges.redeem(provedBy: request, now: now)
      else {
        return .init(ticket: ticket, kind: "proof-rejected", challenge: challenges.mint(hostKey: key, now: now))
      }
      let offered = request.videoDecoders.map { Set($0.hardware + $0.software) } ?? ["hevc"]
      event.codec = await Task.detached { ScreenSharingV2Encoders.preferredCodec(offered)?.rawValue }.value
      event.token = ScreenSharingHostChallenges.randomHex()
    } else {
      event.challenge = challenges.mint(hostKey: key, now: now)
    }
    guard CGPreflightScreenCaptureAccess() else { return .init(ticket: ticket, kind: "permission-missing") }
    do {
      event.displays = try await Self.displays()
      return event
    } catch { return .init(ticket: ticket, kind: "no-display") }
  }

  static func displays() async throws -> [ServerScreenSharingDisplay] {
    try await ScreenSharingCapture.displays().sorted {
      $0.id == CGMainDisplayID() && $1.id != CGMainDisplayID()
    }.compactMap { display in
      guard CGDisplayVendorNumber(display.id) != ScreenSharingHostVirtualDisplay.vendorID else { return nil }
      guard let uuid = CGDisplayCreateUUIDFromDisplayID(display.id)?.takeRetainedValue() else { return nil }
      let screen = NSScreen.screens.first {
        ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == display.id
      }
      let mode = CGDisplayCopyDisplayMode(display.id)
      return .init(
        id: CFUUIDCreateString(nil, uuid) as String, name: screen?.localizedName ?? "Display",
        width: mode?.pixelWidth ?? display.width, height: mode?.pixelHeight ?? display.height)
    }
  }
}
