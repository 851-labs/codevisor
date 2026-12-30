import CodevisorUI
import CoreGraphics

struct HomeSidebarBlockDrag {
  typealias Row = HomeSidebarCollectionRow

  let header: Row.ID
  let order: [Row.ID]
  let row: (Row.ID) -> Row?

  func order(at midY: CGFloat, frames: [Row.ID: CGRect]) -> [Row.ID]? {
    guard let target = blocks.target(dragging: header, midY: midY, frames: frames) else { return nil }
    return placing(at: target)
  }

  private var blocks: SidebarDropBlocks<Row.ID> {
    var members: [HomeSidebarOutline.Block: [Row.ID]] = [:]
    var found: [HomeSidebarOutline.Block] = []
    for id in order {
      guard let block = row(id)?.block, block.level == level else { continue }
      if members[block] == nil { found.append(block) }
      members[block, default: []].append(id)
    }
    return SidebarDropBlocks(
      found.compactMap { block in
        guard let rows = members[block], let first = rows.first else { return nil }
        return SidebarDropBlock(header: first, rows: Array(rows.dropFirst()))
      })
  }

  private var level: HomeSidebarOutline.Block.Level? { row(header)?.block?.level }

  private func placing(at target: Int) -> [Row.ID] {
    var others = order.filter { $0 != header }
    let headers = blocks.headers.filter { $0 != header }
    let anchor = headers.indices.contains(target) ? others.firstIndex(of: headers[target]) : end(in: others)
    others.insert(header, at: anchor ?? others.count)
    return others
  }

  private func end(in others: [Row.ID]) -> Int? {
    others.lastIndex { row($0)?.block?.level == level }.map { $0 + 1 }
  }
}
