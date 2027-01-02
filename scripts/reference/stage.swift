import AppKit
import ApplicationServices
import ScreenCaptureKit
import UniformTypeIdentifiers

let wallpaperTitle = "Reference wallpaper"
let otherWindowWidth: CGFloat = 400

struct StageError: Error, CustomStringConvertible {
  let description: String
}

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
  var value: CFTypeRef?
  return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func text(_ element: AXUIElement, _ name: String) -> String {
  attribute(element, name) as? String ?? ""
}

func children(_ element: AXUIElement) -> [AXUIElement] {
  attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
}

func frame(_ element: AXUIElement) -> CGRect {
  guard let position = attribute(element, kAXPositionAttribute), let size = attribute(element, kAXSizeAttribute)
  else { return .zero }
  var origin = CGPoint.zero
  var extent = CGSize.zero
  AXValueGetValue(position as! AXValue, .cgPoint, &origin)
  AXValueGetValue(size as! AXValue, .cgSize, &extent)
  return CGRect(origin: origin, size: extent)
}

func names(_ element: AXUIElement) -> [String] {
  [kAXIdentifierAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, kAXHelpAttribute,
   kAXPlaceholderValueAttribute].map { text(element, $0) }.filter { !$0.isEmpty }
}

func printTree(_ element: AXUIElement, depth: Int = 0) {
  let area = frame(element)
  let place = "\(Int(area.minX)),\(Int(area.minY)) \(Int(area.width))x\(Int(area.height))"
  let line = [text(element, kAXRoleAttribute), names(element).map { "\"\($0.prefix(60))\"" }.joined(separator: " "), place]
  print(String(repeating: "  ", count: depth) + line.joined(separator: " "))
  for child in children(element) { printTree(child, depth: depth + 1) }
}

func search(_ element: AXUIElement, where matches: (AXUIElement) -> Bool, into found: inout [AXUIElement]) {
  if matches(element) { found.append(element) }
  for child in children(element) { search(child, where: matches, into: &found) }
}

func find(_ app: AXUIElement, _ target: String) throws -> AXUIElement {
  let parts = target.split(separator: "#", maxSplits: 1).map(String.init)
  let (wanted, index) = (parts[0], parts.count > 1 ? Int(parts[1]) ?? 0 : 0)
  var found: [AXUIElement] = []
  search(app, where: { names($0).contains(wanted) }, into: &found)
  if found.isEmpty { search(app, where: { names($0).contains { $0.contains(wanted) } }, into: &found) }
  guard index < found.count else { throw StageError(description: "nothing is called \"\(target)\"") }
  return found[index]
}

func perform(_ action: String, on element: AXUIElement) throws {
  var candidate: AXUIElement? = element
  for _ in 0..<4 {
    guard let current = candidate else { break }
    if AXUIElementPerformAction(current, action as CFString) == .success { return }
    candidate = attribute(current, kAXParentAttribute).map { $0 as! AXUIElement }
  }
  throw StageError(description: "\(names(element)) can't do \(action)")
}

func capture(pid: pid_t, to path: String, isSecondWindow: Bool, scale: CGFloat) async throws {
  let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
  let own = content.windows.filter { $0.owningApplication?.processID == pid && $0.frame.width > 20 }
  let wallpaper = content.windows.filter { $0.title == wallpaperTitle }
  let large = own.filter { $0.frame.width > otherWindowWidth }.sorted { $0.windowID < $1.windowID }
  guard let main = isSecondWindow ? large.dropFirst().first : large.first,
    let display = content.displays.first(where: { $0.frame.intersects(main.frame) })
  else { throw StageError(description: "there is no window to take a picture of") }
  let isOtherWindow = { (window: SCWindow) in
    isSecondWindow && window.windowID == large.first?.windowID
  }
  let shown = wallpaper.prefix(1) + own.filter { !isOtherWindow($0) }
  let configuration = SCStreamConfiguration()
  configuration.sourceRect = main.frame.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
  configuration.width = Int(main.frame.width * scale)
  configuration.height = Int(main.frame.height * scale)
  configuration.showsCursor = false
  configuration.colorSpaceName = CGColorSpace.sRGB
  configuration.captureResolution = .best
  let filter = SCContentFilter(display: display, including: Array(shown))
  let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
  let url = URL(fileURLWithPath: path) as CFURL
  guard let file = CGImageDestinationCreateWithURL(url, UTType.png.identifier as CFString, 1, nil) else {
    throw StageError(description: "\(path) can't be written")
  }
  CGImageDestinationAddImage(file, image, nil)
  CGImageDestinationFinalize(file)
}

@MainActor
func showWallpaper(isColorful: Bool) -> Never {
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)
  let area = NSScreen.screens[0].frame
  let window = NSWindow(contentRect: area, styleMask: [.borderless], backing: .buffered, defer: false)
  window.title = wallpaperTitle
  window.ignoresMouseEvents = true
  window.level = .init(Int(CGWindowLevelForKey(.desktopIconWindow)))
  window.contentView = WallpaperView(frame: NSRect(origin: .zero, size: area.size), isColorful: isColorful)
  window.orderFrontRegardless()
  app.run()
  exit(0)
}

final class WallpaperView: NSView {
  private let isColorful: Bool

  init(frame: NSRect, isColorful: Bool) {
    self.isColorful = isColorful
    super.init(frame: frame)
  }

  required init?(coder: NSCoder) { nil }

  override func draw(_ dirtyRect: NSRect) {
    NSColor(srgbRed: 0.5, green: 0.5, blue: 0.5, alpha: 1).setFill()
    bounds.fill()
    guard isColorful else { return }
    let colors: [NSColor] = [.systemRed, .systemOrange, .systemGreen, .systemBlue, .systemPurple]
    NSGradient(colors: colors)?.draw(in: bounds, angle: 30)
  }
}

func run(_ arguments: [String]) async throws {
  if arguments.first == "wallpaper" { await showWallpaper(isColorful: arguments.last == "colorful") }
  guard arguments.count >= 2, let pid = pid_t(arguments[0]) else {
    throw StageError(description: "usage: stage PID tree|press NAME|menu NAME|shot FILE [SCALE] [second]")
  }
  let app = AXUIElementCreateApplication(pid)
  switch (arguments[1], arguments.count) {
  case ("tree", _): printTree(app)
  case ("press", 3): try perform(kAXPressAction, on: find(app, arguments[2]))
  case ("menu", 3): try perform(kAXShowMenuAction, on: find(app, arguments[2]))
  case ("say", 3):
    DistributedNotificationCenter.default().postNotificationName(
      .init("codevisor.reference.\(pid)"), object: arguments[2], userInfo: nil, deliverImmediately: true)
  case ("shot", 3...):
    let scale = arguments.count > 3 ? Double(arguments[3]) ?? 1 : 1
    try await capture(pid: pid, to: arguments[2], isSecondWindow: arguments.last == "second", scale: scale)
  default: throw StageError(description: "unknown command \(arguments[1])")
  }
}

do {
  try await run(Array(CommandLine.arguments.dropFirst()))
} catch {
  FileHandle.standardError.write(Data("\(error)\n".utf8))
  exit(1)
}
