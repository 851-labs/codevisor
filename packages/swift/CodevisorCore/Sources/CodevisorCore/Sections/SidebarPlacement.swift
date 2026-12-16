import Foundation

public struct SidebarPlacement: Equatable, Sendable {
  public enum Destination: Equatable, Sendable {
    case pinned
    case section(UUID?)
  }

  public let destination: Destination
  public let after: UUID?

  public init(section: UUID?, after: UUID?) {
    self.init(destination: .section(section), after: after)
  }

  public init(destination: Destination, after: UUID?) {
    self.destination = destination
    self.after = after
  }

  public var section: UUID? {
    guard case let .section(id) = destination else { return nil }
    return id
  }

  public func siblings(placing id: UUID, among members: [UUID]) -> [UUID] {
    var siblings = members.filter { $0 != id }
    let predecessor = after.flatMap { after in siblings.firstIndex(of: after) }
    siblings.insert(id, at: predecessor.map { $0 + 1 } ?? 0)
    return siblings
  }
}
