import ApplicationServices
import Foundation

final class ControlElements: @unchecked Sendable {
  static let shared = ControlElements()
  private let lock = NSLock()
  private var active = Set<UInt64>()
  private var lastIndex = 0
  private var records = [UInt64: [Int: Record]]()

  struct Record {
    let element: AXUIElement
    let frame: CGRect?
    let identity: [String]
    init(_ element: AXUIElement) {
      self.element = element
      frame = ControlWindow.frame(of: element)
      identity = [
        kAXRoleAttribute, kAXSubroleAttribute, kAXIdentifierAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
      ].map {
        ControlWindow.attribute(element, $0) as? String ?? ""
      }
    }
  }

  func index(_ node: AXUIElement, in batch: inout [Int: Record]) -> Int {
    let index = lock.withLock {
      lastIndex += 1; return lastIndex
    }
    batch[index] = Record(node)
    return index
  }

  func store(_ batch: [Int: Record], for ticket: UInt64) {
    lock.withLock {
      if records.count >= 64, let oldest = records.keys.min() { records.removeValue(forKey: oldest) }
      records[ticket] = batch
    }
    DispatchQueue.global().asyncAfter(deadline: .now() + 65) { [weak self] in
      self?.expire(ticket)
    }
  }

  private func expire(_ ticket: UInt64) {
    lock.withLock { _ = records.removeValue(forKey: ticket) }
  }

  func retain(_ tickets: Set<UInt64>) {
    lock.withLock {
      for ticket in active.subtracting(tickets) { records.removeValue(forKey: ticket) }
      active = tickets
    }
  }

  func resolve(_ index: Int, ticket: UInt64, window: AXUIElement) throws -> AXUIElement {
    let stale = MacHostFailure("The control changed or is unavailable. Read the app state again.")
    guard let old = lock.withLock({ records[ticket]?[index] }),
      let parent = ControlWindow.attribute(old.element, kAXWindowAttribute), CFEqual(parent, window),
      ControlWindow.attribute(old.element, kAXEnabledAttribute) as? Bool != false
    else { throw stale }
    let current = Record(old.element)
    guard old.frame != nil, old.frame == current.frame, old.identity == current.identity,
      current.identity[1] != "AXSecureTextField"
    else { throw stale }
    return old.element
  }
}
