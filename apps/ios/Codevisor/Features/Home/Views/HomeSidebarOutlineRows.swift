import CodevisorCore
import CodevisorUI
import SwiftUI

struct HomeSidebarOutlineRows {
  typealias Row = HomeSidebarCollectionRow

  let outline: HomeSidebarOutline
  let sections: [CustomSection]
  let sectionActions: HomeSidebarSectionActions
  let actions: HomeSidebarActionHandler
  let listOrder: SidebarListOrder
  let reflow: (() -> Void) -> Void
  let isSelectable: Bool
  let isConversation: Bool
  var selectedID: UUID? = nil
  let expansion: (HomeSidebarOutline.Header) -> Binding<Bool>
  let botRows: (HomeSidebarBot, Row) -> [Row]

  var rows: [Row] {
    outline.items.enumerated().flatMap { index, item in rows(for: item, at: index) }
  }

  func move(_ source: Int, to destination: Int) {
    guard let move = HomeSidebarOutlineMove.resolve(moving: source, to: destination, in: outline) else { return }

    switch move {
    case let .bot(bot, placement): actions.actions.placeBot(bot, placement)
    case let .workspace(id, drop, movesSections):
      reflow { listOrder.commit(drop, of: id, movesSections: movesSections) }
    case let .nested(.workspace(id, target, among)): actions.actions.reorder(id, target, among)
    case let .nested(.tab(tabId, successor, workspace)): actions.actions.moveTab(tabId, successor, workspace)
    case let .section(id, index): sectionActions.reorder(id, index)
    case let .list(groups): reflow { listOrder.arrange(groups) }
    }
  }

  private func rows(for item: HomeSidebarOutline.Item, at index: Int) -> [Row] {
    switch item.row {
    case let .header(header, _):
      [headerRow(header, item: item, at: index)]
    case let .bot(bot, _):
      botRows(bot, itemRow(item, at: index, content: AnyView(EmptyView())))
    case let .entry(entry, _):
      gapRows(above: item, at: index) + [entryRow(entry, item: item, at: index)]
    }
  }

  private func gapRows(above item: HomeSidebarOutline.Item, at index: Int) -> [Row] {
    guard outline.needsGap(above: index) else { return [] }

    let height = HomeSidebarHeaderMetrics(isConversation: isConversation).gap
    return [
      Row(
        id: .gap(item.id), block: item.block, background: .clear, hiddenSeparators: .all,
        content: AnyView(Color.clear.frame(height: height)))
    ]
  }

  private func headerRow(_ header: HomeSidebarOutline.Header, item: HomeSidebarOutline.Item, at index: Int) -> Row {
    let metrics = HomeSidebarHeaderMetrics(isConversation: isConversation, isFirst: index == 0)
    let content = HomeSidebarHeaderRow(
      header: header, isExpanded: expansion(header), isConversation: isConversation, isFirst: index == 0)
    let hiddenSeparators: VerticalEdge.Set = isConversation ? .bottom : .all
    guard !header.isGroup else {
      return Row(
        id: .outline(item.id), outlineIndex: index, drag: .block, block: item.block, background: .clear,
        hiddenSeparators: hiddenSeparators, previewTopInset: 0, menu: newChatMenu(for: header),
        content: AnyView(content))
    }

    return Row(
      id: .outline(item.id), outlineIndex: index, drag: item.block.map { _ in .block }, block: item.block,
      margins: metrics.insets, background: .clear,
      hiddenSeparators: hiddenSeparators, previewTopInset: metrics.gap, menu: sectionMenu(for: header),
      content: AnyView(content))
  }

  private func itemRow(_ item: HomeSidebarOutline.Item, at index: Int, content: AnyView) -> Row {
    Row(
      id: .outline(item.id), outlineIndex: index, drag: .item, block: item.block,
      background: cardEdges(of: item, at: index).map(Row.Background.card) ?? .system,
      selectionID: item.id.itemID, content: content)
  }

  private func entryRow(
    _ entry: HomeSidebarListEntry, item: HomeSidebarOutline.Item, at index: Int
  )
    -> Row
  {
    var row = itemRow(
      item, at: index,
      content: AnyView(HomeSidebarEntryRow(entry: entry, actions: actions, isSelectable: isSelectable)))
    row.menu = entryMenu(entry)
    return row
  }

  private func entryMenu(_ entry: HomeSidebarListEntry) -> HomeSidebarMenu {
    switch entry.row {
    case let .workspace(workspace):
      HomeSidebarWorkspaceMenu(workspace: workspace, actions: actions, sections: entry.depth == 0 ? sections : []).menu
    case let .tab(tab, owner):
      HomeSidebarTabMenu(row: tab, workspace: owner.workspace, actions: actions).menu
    }
  }

  private func cardEdges(of item: HomeSidebarOutline.Item, at index: Int) -> HomeSidebarCardEdges? {
    guard !isConversation, !item.isHeader, item.id != selectedID.map(HomeSidebarOutline.RowID.item) else { return nil }
    return outline.cardEdges(at: index)
  }

  private func sectionMenu(for header: HomeSidebarOutline.Header) -> HomeSidebarMenu? {
    guard case let .section(section) = header else { return nil }
    return HomeSidebarSectionMenu(section: section, sections: sections, actions: sectionActions).menu
  }

  private func newChatMenu(for header: HomeSidebarOutline.Header) -> HomeSidebarMenu? {
    guard case let .group(_, heading) = header, let target = heading.newChatTarget, target.isBareMachine else {
      return nil
    }
    var menu = HomeSidebarMenu()
    menu.add(.action("New Chat", systemImage: "square.and.pencil") { actions.actions.newChat(target) })
    return menu
  }
}

extension HomeSidebarOutline.Header {
  fileprivate var isGroup: Bool {
    guard case .group = self else { return false }
    return true
  }
}

extension HomeSidebarOutline.RowID {
  fileprivate var itemID: UUID? {
    guard case let .item(id) = self else { return nil }
    return id
  }
}
