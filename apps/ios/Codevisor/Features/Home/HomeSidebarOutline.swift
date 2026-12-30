import CodevisorCore
import CodevisorUI
import Foundation

struct HomeSidebarOutline {
  nonisolated enum RowID: Hashable, Sendable {
    case header(String)
    case item(UUID)
  }

  enum Header {
    case pinned
    case section(CustomSection)
    case list(String)
    case group(String, SidebarWorkspaceGroup.Heading)

    static let listID = "list"

    var id: String {
      switch self {
      case .pinned: SidebarWorkspaceGroup.pinnedID
      case let .section(section): SidebarWorkspaceGroup.customSectionID(section.id)
      case .list: Self.listID
      case let .group(id, _): id
      }
    }
  }

  enum Area: Hashable {
    case pinned
    case section(UUID)
    case list(group: String)
    case noProject(group: String)
  }

  struct Block: Hashable {
    enum Level {
      case section
      case list
    }

    let level: Level
    let id: String

    static func section(_ id: UUID) -> Self { Self(level: .section, id: id.uuidString) }

    static func list(_ group: String) -> Self { Self(level: .list, id: group) }
  }

  enum Row {
    case header(Header, isExpanded: Bool)
    case bot(HomeSidebarBot, section: UUID?)
    case entry(HomeSidebarListEntry, area: Area)
  }

  struct Item: Identifiable {
    let row: Row

    var isHeader: Bool {
      guard case .header = row else { return false }
      return true
    }

    var isNoProject: Bool {
      guard case .entry(_, .noProject) = row else { return false }
      return true
    }

    var block: Block? {
      switch row {
      case let .header(.section(section), _): .section(section.id)
      case let .header(.group(id, _), _): .list(id)
      case .header: nil
      case let .bot(_, section): section.map(Block.section)
      case .entry(_, .pinned): nil
      case let .entry(_, .section(id)): .section(id)
      case let .entry(_, .list(group)), let .entry(_, .noProject(group)): .list(group)
      }
    }

    var id: RowID {
      switch row {
      case let .header(header, _): .header(header.id)
      case let .bot(bot, _): .item(bot.id)
      case let .entry(entry, _): .item(entry.id)
      }
    }
  }

  struct Expansion {
    var pinned = true
    var list = true
    var collapsedIDs: Set<String> = []

    func isExpanded(_ id: String) -> Bool { !collapsedIDs.contains(id) }
  }

  var grouping = SidebarGrouping.flat
  var items: [Item] = []

  func cardEdges(at index: Int) -> HomeSidebarCardEdges {
    HomeSidebarCardEdges(top: !sharesCard(index - 1, index), bottom: !sharesCard(index, index + 1))
  }

  func needsGap(above index: Int) -> Bool {
    guard index > 0, items[index].isNoProject, !items[index - 1].isNoProject else { return false }
    return items[index - 1].id != .header(Header.listID)
  }

  static func bots(_ content: HomeSidebarContent, expansion: Expansion) -> Self {
    var outline = Self()
    outline.append(content.unsectionedBots.map { .bot($0, section: nil) })
    for group in content.botSectionGroups {
      let isExpanded = expansion.isExpanded(group.collapseID)
      outline.append([.header(.section(group.section), isExpanded: isExpanded)])
      if isExpanded { outline.append(group.bots.map { .bot($0, section: group.section.id) }) }
    }
    return outline
  }

  static func code(_ content: HomeSidebarContent, expansion: Expansion) -> Self {
    var outline = Self(grouping: content.grouping)
    if !content.pinned.isEmpty {
      outline.appendSection(.pinned, isExpanded: expansion.pinned, content.pinned, area: .pinned)
    }
    for group in content.sections {
      let isExpanded = expansion.isExpanded(group.collapseID)
      outline.appendSection(.section(group.section), isExpanded: isExpanded, group.workspaces, area: .section(group.id))
    }
    outline.append([.header(.list(content.listTitle), isExpanded: expansion.list)])
    guard expansion.list else { return outline }

    for group in content.groups {
      outline.appendGroup(group, isExpanded: group.heading == nil || expansion.isExpanded(group.id))
    }
    return outline
  }

  private func sharesCard(_ upper: Int, _ lower: Int) -> Bool {
    guard items.indices.contains(upper), items.indices.contains(lower) else { return false }
    guard !items[upper].isHeader, !items[lower].isHeader else { return false }
    return items[upper].isNoProject == items[lower].isNoProject
  }

  private mutating func append(_ rows: [Row]) {
    items += rows.map(Item.init(row:))
  }

  private mutating func appendSection(
    _ header: Header, isExpanded: Bool, _ workspaces: [HomeSidebarWorkspace], area: Area
  ) {
    append([.header(header, isExpanded: isExpanded)])
    if isExpanded { append(HomeSidebarListEntry.flatten(workspaces).map { .entry($0, area: area) }) }
  }

  private mutating func appendGroup(_ group: HomeSidebarContent.Group, isExpanded: Bool) {
    if let heading = group.heading { append([.header(.group(group.id, heading), isExpanded: isExpanded)]) }
    let area: Area = group.isNoProject ? .noProject(group: group.id) : .list(group: group.id)
    if isExpanded { append(HomeSidebarListEntry.flatten(group.workspaces).map { .entry($0, area: area) }) }
  }
}
