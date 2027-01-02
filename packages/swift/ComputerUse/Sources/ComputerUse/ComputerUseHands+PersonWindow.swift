import AppKit
import ApplicationServices

struct ComputerUseStackedWindow: Equatable {
  let id: CGWindowID
  let pid: pid_t
  let frame: CGRect
}

struct ComputerUseCoveringWindow {
  let element: AXUIElement
  let window: ComputerUseStackedWindow
}

struct ComputerUseWindowsAbove {
  let target: CGWindowID
  let ofActiveApp: [ComputerUseCoveringWindow]
  let ofOtherApps: [ComputerUseCoveringWindow]
}

func computerUseIsCovered(_ window: CGWindowID, by other: CGWindowID, frontToBack: [CGWindowID]) -> Bool {
  guard let place = frontToBack.firstIndex(of: window), let cover = frontToBack.firstIndex(of: other) else {
    return false
  }
  return cover < place
}

func computerUseWindowsToKeepAbove(
  _ target: CGWindowID, active: pid_t, frontToBack: [ComputerUseStackedWindow]
) -> [ComputerUseStackedWindow] {
  guard let place = frontToBack.firstIndex(where: { $0.id == target }) else { return [] }
  let frontOfActiveApp = frontToBack[..<place].first { $0.pid == active }
  var stack = [frontToBack[place]]
  for window in frontToBack[..<place].reversed() where window.pid != frontToBack[place].pid {
    let isCovering = stack.contains { $0.frame.intersects(window.frame) }
    if isCovering || window == frontOfActiveApp { stack.append(window) }
  }
  return Array(stack.dropFirst())
}

extension ComputerUseHands {
  func windowsAbove(_ target: CGWindowID?, pid: pid_t) -> ComputerUseWindowsAbove? {
    guard let target, let active = NSWorkspace.shared.frontmostApplication?.processIdentifier, active != pid else {
      return nil
    }
    let above = computerUseWindowsToKeepAbove(target, active: active, frontToBack: windowsFrontToBack())
    let backToFront = coveringWindows(above)
    guard !backToFront.isEmpty else { return nil }
    return ComputerUseWindowsAbove(
      target: target, ofActiveApp: backToFront.filter { $0.window.pid == active },
      ofOtherApps: backToFront.filter { $0.window.pid != active })
  }

  func keepAbove(_ above: ComputerUseWindowsAbove?, within seconds: TimeInterval = 0) {
    guard let above else { return }
    let all = above.ofActiveApp + above.ofOtherApps
    let wasLifted = computerUseSettles(attempts: 1 + Int(seconds / stackingInterval), interval: stackingInterval) {
      let order = windowsFrontToBack().map(\.id)
      return all.contains { computerUseIsCovered($0.window.id, by: above.target, frontToBack: order) }
    }
    guard wasLifted else { return }
    raise(above.ofActiveApp, over: above.target)
    raise(above.ofOtherApps, over: above.target)
  }

  private func raise(_ backToFront: [ComputerUseCoveringWindow], over target: CGWindowID) {
    var below = [target]
    for cover in backToFront {
      _ = axPerformAction(cover.element, kAXRaiseAction as CFString, pid: cover.window.pid)
      _ = computerUseSettles(attempts: 15, interval: stackingInterval) {
        let order = windowsFrontToBack().map(\.id)
        return below.allSatisfy { computerUseIsCovered($0, by: cover.window.id, frontToBack: order) }
      }
      below.append(cover.window.id)
    }
  }

  private func coveringWindows(_ windows: [ComputerUseStackedWindow]) -> [ComputerUseCoveringWindow] {
    var elements: [CGWindowID: AXUIElement] = [:]
    for pid in Set(windows.map(\.pid)) {
      let application = AXUIElementCreateApplication(pid)
      AXUIElementSetMessagingTimeout(application, 0.2)
      for element in elementsAttribute(application, kAXWindowsAttribute) {
        if let id = computerUseWindowID(for: element) { elements[id] = element }
      }
    }
    return windows.compactMap { window in
      elements[window.id].map { ComputerUseCoveringWindow(element: $0, window: window) }
    }
  }

  private func windowsFrontToBack() -> [ComputerUseStackedWindow] {
    let windows =
      CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
    return (windows ?? []).compactMap { info in
      guard info[kCGWindowLayer as String] as? Int == 0,
        let id = (info[kCGWindowNumber as String] as? NSNumber)?.uint32Value,
        let pid = (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
        let bounds = info[kCGWindowBounds as String] as? NSDictionary,
        let frame = CGRect(dictionaryRepresentation: bounds)
      else { return nil }
      return ComputerUseStackedWindow(id: id, pid: pid, frame: frame)
    }
  }
}

private let stackingInterval = 0.004
