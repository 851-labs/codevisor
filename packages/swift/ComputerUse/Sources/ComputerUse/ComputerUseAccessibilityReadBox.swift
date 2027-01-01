import AppKit
import ApplicationServices
import Foundation

func computerUseAccessibilityReadRequiresMainThread(
  targetPID: pid_t?,
  currentPID: pid_t = ProcessInfo.processInfo.processIdentifier,
  isMainThread: Bool = Thread.isMainThread
) -> Bool {
  !isMainThread && (targetPID == nil || targetPID == currentPID)
}

private final class ComputerUseAccessibilityReadBox<Value>: @unchecked Sendable {
  let operation: () -> Value
  var value: Value?

  init(operation: @escaping () -> Value) {
    self.operation = operation
  }
}

func computerUsePerformAccessibilityRead<Value>(
  targetPID: pid_t?,
  _ operation: @escaping () -> Value
) -> Value {
  guard
    computerUseAccessibilityReadRequiresMainThread(targetPID: targetPID)
  else { return operation() }

  let box = ComputerUseAccessibilityReadBox(operation: operation)
  DispatchQueue.main.sync {
    box.value = box.operation()
  }
  return box.value!
}

private func computerUseAccessibilityElementPID(_ element: AXUIElement) -> pid_t? {
  var pid: pid_t = 0
  return AXUIElementGetPid(element, &pid) == .success ? pid : nil
}

package func copyAttribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
  let targetPID = computerUseAccessibilityElementPID(element)
  return computerUsePerformAccessibilityRead(targetPID: targetPID) {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success
      ? value
      : nil
  }
}

func stringAttribute(_ element: AXUIElement, _ name: String) -> String? {
  copyAttribute(element, name) as? String
}

func elementAttribute(_ element: AXUIElement, _ name: String) -> AXUIElement? {
  copyAttribute(element, name) as! AXUIElement?
}

package func elementsAttribute(_ element: AXUIElement, _ name: String) -> [AXUIElement] {
  copyAttribute(element, name) as? [AXUIElement] ?? []
}

func frame(of element: AXUIElement) -> CGRect? {
  guard let positionValue = copyAttribute(element, kAXPositionAttribute),
    let sizeValue = copyAttribute(element, kAXSizeAttribute),
    CFGetTypeID(positionValue) == AXValueGetTypeID(),
    CFGetTypeID(sizeValue) == AXValueGetTypeID()
  else { return nil }
  let position = positionValue as! AXValue
  let size = sizeValue as! AXValue
  var origin = CGPoint.zero
  var dimensions = CGSize.zero
  guard AXValueGetValue(position, .cgPoint, &origin), AXValueGetValue(size, .cgSize, &dimensions)
  else { return nil }
  return CGRect(origin: origin, size: dimensions)
}

func frameObject(_ frame: CGRect) -> [String: Double] {
  ["x": frame.minX, "y": frame.minY, "width": frame.width, "height": frame.height]
}
