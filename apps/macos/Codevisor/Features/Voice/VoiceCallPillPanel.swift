import AppKit
import CodevisorCore
import SwiftUI

@MainActor
final class VoiceCallPillPanel {
  static let shared = VoiceCallPillPanel()

  private static let anchorKey = "voice.callPill.anchor"
  private static let liftAboveWindowBottom: CGFloat = 64

  private var environment: AppEnvironment?
  private var panel: NSPanel?
  private var isPlaced = false
  private var observation: UInt64 = 0

  func attach(to environment: AppEnvironment) {
    self.environment = environment
    follow()
  }

  private func follow() {
    guard let environment else { return }

    observation &+= 1
    let isOnCall = withObservationTracking {
      environment.voiceCalls.call != nil
    } onChange: { [weak self, observation] in
      Task { @MainActor in self?.observedChange(during: observation) }
    }
    if isOnCall {
      show(for: environment)
    } else {
      hide()
    }
  }

  private func observedChange(during observed: UInt64) {
    guard observed == observation else { return }
    follow()
  }

  private func show(for environment: AppEnvironment) {
    guard panel == nil else { return }

    let panel = makePanel()
    self.panel = panel
    panel.contentView = NSHostingView(
      rootView: VoiceCallPillContent(
        environment: environment,
        onResize: { [weak self] in self?.fit($0) },
        onMove: { [weak self] in self?.rememberAnchor() }))
    panel.orderFrontRegardless()
  }

  private func hide() {
    panel?.orderOut(nil)
    panel = nil
    isPlaced = false
  }

  private func makePanel() -> NSPanel {
    let panel = NSPanel(
      contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.level = .floating
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false
    panel.hidesOnDeactivate = false
    panel.isReleasedWhenClosed = false
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    panel.setAccessibilityTitle("Voice call")
    return panel
  }

  private func fit(_ size: CGSize) {
    guard let panel, size.width > 0, size.height > 0 else { return }

    let anchor = isPlaced ? Self.anchor(of: panel.frame) : startingAnchor
    isPlaced = true
    let frame = CGRect(x: anchor.x - size.width / 2, y: anchor.y, width: size.width, height: size.height)
    panel.setFrame(Self.keptOnScreen(frame), display: true)
  }

  private func rememberAnchor() {
    guard let panel else { return }
    UserDefaults.standard.set(NSStringFromPoint(Self.anchor(of: panel.frame)), forKey: Self.anchorKey)
  }

  private var startingAnchor: CGPoint {
    if let remembered = UserDefaults.standard.string(forKey: Self.anchorKey) { return NSPointFromString(remembered) }

    let home = Self.mainWindowFrame ?? NSScreen.main?.visibleFrame ?? .zero
    return CGPoint(x: home.midX, y: home.minY + Self.liftAboveWindowBottom - VoiceCallPillContent.margin)
  }

  private static var mainWindowFrame: CGRect? {
    let windows = [NSApp.mainWindow, NSApp.keyWindow] + NSApp.windows.map(Optional.some)
    return windows.compactMap(\.self).first { $0.isVisible && $0.styleMask.contains(.titled) && !($0 is NSPanel) }?
      .frame
  }

  private static func anchor(of frame: CGRect) -> CGPoint {
    CGPoint(x: frame.midX, y: frame.minY)
  }

  private static func keptOnScreen(_ frame: CGRect) -> CGRect {
    let screens = NSScreen.screens
    guard let screen = screens.first(where: { $0.visibleFrame.intersects(frame) }) ?? NSScreen.main else {
      return frame
    }

    let visible = screen.visibleFrame
    var kept = frame
    kept.origin.x = min(max(frame.minX, visible.minX), max(visible.minX, visible.maxX - frame.width))
    kept.origin.y = min(max(frame.minY, visible.minY), max(visible.minY, visible.maxY - frame.height))
    return kept
  }
}
