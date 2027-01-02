import AppKit
import ApplicationServices

struct ComputerUsePersonWindow {
  let element: AXUIElement
  let windowID: CGWindowID
  let pid: pid_t
  let target: CGWindowID
}

func computerUseIsCovered(_ window: CGWindowID, by other: CGWindowID, frontToBack: [CGWindowID]) -> Bool {
  guard let place = frontToBack.firstIndex(of: window), let cover = frontToBack.firstIndex(of: other) else {
    return false
  }
  return cover < place
}

extension ComputerUseHands {
  func personWindow(inFrontOf target: CGWindowID?, pid: pid_t) -> ComputerUsePersonWindow? {
    guard let target, let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier != pid else {
      return nil
    }
    let application = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(application, 0.2)
    guard let element = elementAttribute(application, kAXFocusedWindowAttribute),
      let windowID = computerUseWindowID(for: element),
      computerUseIsCovered(target, by: windowID, frontToBack: windowsFrontToBack())
    else { return nil }
    return ComputerUsePersonWindow(element: element, windowID: windowID, pid: app.processIdentifier, target: target)
  }

  func keepInFront(_ person: ComputerUsePersonWindow?, within seconds: TimeInterval = 0) {
    guard let person else { return }
    let deadline = ProcessInfo.processInfo.systemUptime + seconds
    repeat {
      if computerUseIsCovered(person.windowID, by: person.target, frontToBack: windowsFrontToBack()) {
        _ = axPerformAction(person.element, kAXRaiseAction as CFString, pid: person.pid)
        return
      }
      if seconds > 0 { Thread.sleep(forTimeInterval: 0.004) }
    } while ProcessInfo.processInfo.systemUptime < deadline
  }

  private func windowsFrontToBack() -> [CGWindowID] {
    let windows =
      CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
    return (windows ?? []).compactMap { ($0[kCGWindowNumber as String] as? NSNumber)?.uint32Value }
  }
}
