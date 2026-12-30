import CodevisorCore
import Foundation

@MainActor
public struct SidebarListOrder {
  private let environment: AppEnvironment
  private let grouping: SidebarGrouping
  private let orderKeys: [String: String]

  public init(environment: AppEnvironment, grouping: SidebarGrouping, orderKeys: [String: String]) {
    self.environment = environment
    self.grouping = grouping
    self.orderKeys = orderKeys
  }

  public func commit(_ drop: SidebarItemDrop, of id: UUID, movesSections: Bool) {
    switch drop {
    case let .move(destination):
      environment.moveWorkspace(id, to: destination)
    case let .place(placement, siblings):
      environment.placeWorkspace(id, at: placement, among: siblings, movingSection: movesSections)
    case let .arrange(groupIDs):
      environment.moveWorkspace(id, to: .section(nil))
      arrange(groupIDs)
    }
  }

  public func arrange(_ groupIDs: [String]) {
    guard let key = grouping.orderPreferenceKey else { return }

    let archived = Set(
      environment.navigationStore.workspaceEntries.archived.map { SidebarWorkspaceGroup.noProjectID($0.id) })
    let saved = environment.preferences.value(forKey: key, default: [String]()).filter { !archived.contains($0) }
    let shown = groupIDs.map { orderKeys[$0] ?? $0 }
    environment.preferences.set(Self.arranging(shown, in: saved), forKey: key)
  }

  nonisolated static func arranging(_ shown: [String], in saved: [String]) -> [String] {
    var seen: Set<String> = []
    let order = (saved + shown).filter { seen.insert($0).inserted }
    return ListReorder.arranging(shown, in: order)
  }
}

extension SidebarWorkspaceGroup {
  public static func orderKeys(_ groups: [SidebarWorkspaceGroup]) -> [String: String] {
    Dictionary(groups.map { ($0.id, $0.orderKey) }, uniquingKeysWith: { first, _ in first })
  }
}
