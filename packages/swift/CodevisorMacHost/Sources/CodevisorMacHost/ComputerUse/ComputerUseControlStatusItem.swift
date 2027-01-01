import AppKit
import CoreGraphics
import Foundation
import QuartzCore

@MainActor
private final class ComputerUseStatusView: NSView {
  var icons: [NSImage] = [] {
    didSet { needsDisplay = true }
  }
  var isActive = false {
    didSet { needsDisplay = true }
  }
  var cursorColor = NSColor(calibratedWhite: 0.94, alpha: 1) {
    didSet { needsDisplay = true }
  }
  var onActivate: (() -> Void)?

  override var acceptsFirstResponder: Bool { true }

  override func accessibilityPerformPress() -> Bool {
    onActivate?()
    return true
  }

  override func keyDown(with event: NSEvent) {
    switch event.keyCode {
    case 36, 49, 76: onActivate?()
    default: super.keyDown(with: event)
    }
  }

  override func mouseDown(with event: NSEvent) {
    onActivate?()
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    guard let context = NSGraphicsContext.current?.cgContext else { return }
    context.setAllowsAntialiasing(true)
    context.setShouldAntialias(true)

    let chipHeight = min(ComputerUseStatusMetrics.chipHeight, bounds.height)
    let chipRect = CGRect(
      x: bounds.minX,
      y: bounds.midY - chipHeight / 2,
      width: bounds.width,
      height: chipHeight
    )
    let capsule = NSBezierPath(
      roundedRect: chipRect,
      xRadius: chipHeight / 2,
      yRadius: chipHeight / 2
    )
    NSColor.labelColor.withAlphaComponent(isActive ? 0.24 : 0.16).setFill()
    capsule.fill()

    for (index, icon) in icons.enumerated() {
      icon.draw(
        in: ComputerUseStatusMetrics.iconFrame(index: index, in: bounds),
        from: .zero,
        operation: .sourceOver,
        fraction: 1,
        respectFlipped: true,
        hints: [.interpolation: NSImageInterpolation.high]
      )
    }

    let cursorPath = computerUsePointerPath(
      in: ComputerUseStatusMetrics.cursorFrame(appCount: icons.count, in: bounds),
      rotation: ComputerUseStatusMetrics.cursorArtworkRotation
    )
    NSGraphicsContext.saveGraphicsState()
    let shadow = NSShadow()
    shadow.shadowBlurRadius = 0.8
    shadow.shadowOffset = CGSize(width: 0, height: -0.3)
    shadow.shadowColor = NSColor.black.withAlphaComponent(0.16)
    shadow.set()
    cursorColor.setFill()
    cursorPath.fill()
    NSGraphicsContext.restoreGraphicsState()
  }
}

struct ControlItem: Decodable {
  let id: UInt64
  let pid: pid_t
  let app: String
  let agent: String
  let color: Int
  let recording: Bool
}

@MainActor
final class ComputerUseControlStatusItem: NSObject {
  static let shared = ComputerUseControlStatusItem()

  private var entries: [ControlItem] = []
  private var statusItem: NSStatusItem?
  private var statusView: ComputerUseStatusView?

  override init() {
    super.init()
    NSWorkspace.shared.notificationCenter.addObserver(
      self, selector: #selector(terminated(_:)), name: NSWorkspace.didTerminateApplicationNotification, object: nil)
  }

  @objc private func terminated(_ notification: Notification) {
    guard let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
    for entry in entries where entry.pid == app.processIdentifier { captureReply(entry.id, "terminated") }
  }

  func apply(_ items: [ControlItem]) {
    entries = items.filter { item in
      if item.pid == 0 { return true }
      guard let app = NSRunningApplication(processIdentifier: item.pid), !app.isTerminated else {
        captureReply(item.id, "terminated")
        return false
      }
      return true
    }.sorted { lhs, rhs in
      let order = lhs.app.localizedCaseInsensitiveCompare(rhs.app)
      return order == .orderedSame ? lhs.agent < rhs.agent : order == .orderedAscending
    }
    refresh()
  }

  private func refresh() {
    guard !entries.isEmpty else {
      if let statusItem {
        NSStatusBar.system.removeStatusItem(statusItem)
        self.statusItem = nil
        statusView = nil
      }
      return
    }

    var seen = Set<pid_t>()
    let visibleApps = entries.filter { seen.insert($0.pid).inserted }.prefix(4)
    let width = ComputerUseStatusMetrics.width(appCount: visibleApps.count)
    let item: NSStatusItem
    if let statusItem {
      item = statusItem
    } else {
      item = NSStatusBar.system.statusItem(withLength: width)
      let view = ComputerUseStatusView(
        frame: CGRect(
          x: 0,
          y: 0,
          width: width,
          height: NSStatusBar.system.thickness
        )
      )
      view.toolTip = "Computer Use"
      view.setAccessibilityElement(true)
      view.setAccessibilityRole(.menuButton)
      view.setAccessibilityLabel("Computer Use")
      view.onActivate = { [weak self] in
        self?.showMenu()
      }
      item.view = view
      statusItem = item
      statusView = view
    }

    item.length = width
    if let statusView {
      statusView.frame.size = CGSize(width: width, height: NSStatusBar.system.thickness)
      statusView.icons = visibleApps.map { applicationIcon(pid: $0.pid) }
      statusView.cursorColor =
        entries.count == 1
        ? ComputerUseCursorPalette.color(at: entries.first?.color ?? 0)
        : NSColor(calibratedWhite: 0.94, alpha: 1)
    }
  }

  private func showMenu() {
    guard let statusView else { return }
    let menu = NSMenu()
    menu.autoenablesItems = false

    for entry in entries {
      let action = entry.recording ? "Stop Recording" : "Stop Using"
      let title = "\(action) \(entry.app)" + (entry.agent.isEmpty ? "" : " — \(entry.agent)")
      let menuItem = NSMenuItem(
        title: title,
        action: #selector(stopUsing(_:)),
        keyEquivalent: ""
      )
      let attributedTitle = NSMutableAttributedString(
        string: "● ",
        attributes: [
          .foregroundColor: ComputerUseCursorPalette.color(at: entry.color)
        ]
      )
      attributedTitle.append(
        NSAttributedString(
          string: title,
          attributes: [.foregroundColor: NSColor.labelColor]
        ))
      menuItem.attributedTitle = attributedTitle
      menuItem.target = self
      menuItem.representedObject = NSNumber(value: entry.id)
      menuItem.image = applicationIcon(pid: entry.pid)
      menuItem.image?.size = CGSize(width: 18, height: 18)
      menu.addItem(menuItem)
    }
    statusView.isActive = true
    statusView.displayIfNeeded()
    defer { statusView.isActive = false }
    menu.popUp(
      positioning: nil,
      at: CGPoint(x: statusView.bounds.minX, y: statusView.bounds.minY),
      in: statusView
    )
  }

  @objc private func stopUsing(_ sender: NSMenuItem) {
    guard let id = (sender.representedObject as? NSNumber)?.uint64Value,
      entries.contains(where: { $0.id == id })
    else { return }
    captureReply(id, "stopped")
  }

  private func applicationIcon(pid: pid_t) -> NSImage {
    if let app = NSRunningApplication(processIdentifier: pid),
      let bundleURL = app.bundleURL
    {
      let icon = NSWorkspace.shared.icon(forFile: bundleURL.path)
      icon.size = CGSize(width: 18, height: 18)
      return icon
    }
    return NSImage(
      systemSymbolName: "app.fill",
      accessibilityDescription: "Controlled app"
    ) ?? NSImage(size: CGSize(width: 18, height: 18))
  }

}
