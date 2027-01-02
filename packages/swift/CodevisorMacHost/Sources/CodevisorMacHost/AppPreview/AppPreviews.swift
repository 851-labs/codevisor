import AppKit
import ComputerUse
import Foundation

@MainActor
final class AppPreviews {
  struct Control: Decodable, Equatable {
    let session: String
    let pid: pid_t
    let window: CGWindowID
    let app: String
    let width: Double
    let height: Double
  }

  private final class Shown {
    let capture: AppPreviewCapture
    var viewers: [UUID: AppPreviewPeer] = [:]
    init(capture: AppPreviewCapture) { self.capture = capture }
  }

  static let shared = AppPreviews()
  var onChange: (() -> Void)?
  private var controls: [String: Control] = [:]
  private var shown: [String: Shown] = [:]

  func control(_ session: String) -> Control? { controls[session] }

  func size(_ session: String) -> CGSize {
    if let shown = shown[session], !shown.viewers.isEmpty { return shown.capture.size }
    guard let control = controls[session] else { return CGSize(width: 640, height: 360) }
    return appPreviewSize(window: CGSize(width: control.width, height: control.height), scale: 1)
  }

  func notice(_ session: String) -> String? {
    controls[session].flatMap {
      ComputerUseWindowVisibility.current(windowID: $0.window, pid: $0.pid).notice(appName: $0.app)
    }
  }

  func bringForward(_ session: String) {
    guard let control = controls[session.lowercased()],
      let app = NSRunningApplication(processIdentifier: control.pid)
    else { return }
    if NSApp.isActive { NSApp.yieldActivation(to: app) }
    app.activate()
  }

  func apply(_ next: [Control]) {
    controls = Dictionary(next.map { ($0.session.lowercased(), $0) }) { $1 }
    for (session, view) in shown {
      if let control = controls[session] {
        view.capture.show(control.window)
      } else {
        view.capture.stop()
        shown[session] = nil
      }
    }
    onChange?()
  }

  func watch(_ session: String, with peer: AppPreviewPeer) -> UUID? {
    guard let control = controls[session] else { return nil }
    let view =
      shown[session]
      ?? Shown(
        capture: AppPreviewCapture { [weak self] size in
          self?.shown[session]?.viewers.values.forEach { $0.prepare(size: size) }
        })
    shown[session] = view
    let viewer = UUID()
    view.viewers[viewer] = peer
    view.capture.frames.show(to: viewer, peer.frames)
    view.capture.show(control.window)
    tell(control.session, view.viewers.count)
    return viewer
  }

  func leave(_ session: String, _ viewer: UUID) {
    guard let view = shown[session], view.viewers.removeValue(forKey: viewer) != nil else { return }
    view.capture.frames.hide(from: viewer)
    if view.viewers.isEmpty {
      view.capture.stop()
      shown[session] = nil
    }
    if let control = controls[session] { tell(control.session, view.viewers.count) }
  }

  private func tell(_ session: String, _ viewers: Int) {
    captureReply(0, "watched", ["session": session, "viewers": viewers])
  }
}
