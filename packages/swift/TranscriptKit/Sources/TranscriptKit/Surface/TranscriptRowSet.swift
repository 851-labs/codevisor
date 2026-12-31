import CoreGraphics
import Foundation

public struct TranscriptRowSet: Sendable {
  public typealias Row = TranscriptPresentationRow

  public var projectedRows: [Row] = [] {
    didSet { projectedRevision &+= 1 }
  }
  public var bottomClearance: CGFloat? {
    didSet { projectedRevision &+= 1 }
  }
  private var projectedRevision: UInt64 = 0
  private var resolvedProjectedRevision: UInt64?
  public var activeRows: [Row] = []
  public private(set) var rows: [Row] = []
  public private(set) var rowByKey: [String: Row] = [:]
  public var activeRowsRange: Range<Int>?

  public init() {}

  public struct Resolution: Equatable, Sendable {
    public let rows: [Row]
    public let activeRange: Range<Int>?

    public init(rows: [Row], activeRange: Range<Int>?) {
      self.rows = rows
      self.activeRange = activeRange
    }
  }

  public static func resolve(projectedRows: [Row], activeRows: [Row], bottomClearance: CGFloat? = nil) -> Resolution {
    let resolution = resolveActive(projectedRows: projectedRows, activeRows: activeRows)
    guard let bottomClearance else { return resolution }

    return Resolution(rows: resolution.rows + [bottomSpacer(bottomClearance)], activeRange: resolution.activeRange)
  }

  private static func bottomSpacer(_ clearance: CGFloat) -> Row {
    let height = max(1, clearance)
    return Row(id: .bottomSpacer, content: .bottomSpacer(height), estimatedHeight: height)
  }

  private static func resolveActive(projectedRows: [Row], activeRows: [Row]) -> Resolution {
    guard let liveRange = liveRange(in: projectedRows) else {
      return Resolution(rows: projectedRows, activeRange: nil)
    }
    guard areRows(activeRows, ofLiveTurnIn: projectedRows[liveRange.lowerBound]) else {
      return Resolution(rows: projectedRows, activeRange: liveRange)
    }

    var result = projectedRows
    result.replaceSubrange(liveRange, with: activeRows)
    return Resolution(
      rows: result, activeRange: liveRange.lowerBound..<(liveRange.lowerBound + activeRows.count))
  }

  public static func liveRows(projectedRows: [Row], activeRows: [Row]) -> [Row] {
    guard let liveRange = liveRange(in: projectedRows) else { return [] }
    guard areRows(activeRows, ofLiveTurnIn: projectedRows[liveRange.lowerBound]) else {
      return Array(projectedRows[liveRange])
    }
    return activeRows
  }

  private static func liveRange(in rows: [Row]) -> Range<Int>? {
    guard let last = rows.lastIndex(where: { $0.liveTurn != nil }) else { return nil }
    let settledBefore = rows[..<last].lastIndex { $0.liveTurn == nil }
    return (settledBefore.map { $0 + 1 } ?? 0)..<(last + 1)
  }

  private static func areRows(_ activeRows: [Row], ofLiveTurnIn projectedRow: Row) -> Bool {
    guard let projected = projectedRow.liveTurn, let active = activeRows.first?.liveTurn else { return false }
    return active.standsIn(for: projected)
  }

  public static func reversePrependCount(from oldRows: [Row], to newRows: [Row]) -> Int? {
    guard !oldRows.isEmpty, newRows.count > oldRows.count else { return nil }
    let insertedCount = newRows.count - oldRows.count
    guard
      zip(oldRows, newRows.dropFirst(insertedCount)).allSatisfy({ old, new in
        old.id == new.id
      })
    else { return nil }
    return insertedCount
  }

  public static func geometryChanged(from oldRows: [Row], to newRows: [Row]) -> Bool {
    oldRows.count != newRows.count
      || zip(oldRows, newRows).contains { old, new in
        old.id != new.id
          || old.estimatedHeight != new.estimatedHeight
          || old.measurementRevision != new.measurementRevision
      }
  }

  public func geometryChanged(comparedTo newRows: [Row]) -> Bool {
    Self.geometryChanged(from: rows, to: newRows)
  }

  @discardableResult
  public mutating func replaceRows(_ newRows: [Row]) -> [String: Row] {
    let previousRowsByKey = rowByKey
    rows = Self.droppingDuplicateLayoutKeys(newRows)
    rowByKey = Self.rowsByLayoutKey(rows)
    return previousRowsByKey
  }

  public static func droppingDuplicateLayoutKeys(_ rows: [Row]) -> [Row] {
    var seenKeys = Set<String>()
    return rows.filter { seenKeys.insert($0.layoutKey).inserted }
  }

  public static func rowsByLayoutKey(_ rows: [Row]) -> [String: Row] {
    Dictionary(rows.map { ($0.layoutKey, $0) }, uniquingKeysWith: { first, _ in first })
  }

  public enum ActiveReplacement: Equatable, Sendable {
    case inPlace(range: Range<Int>, previousRows: [Row])
    case rebuild(rows: [Row])
  }

  public mutating func replaceActiveRows(_ newActiveRows: [Row]) -> ActiveReplacement {
    if resolvedProjectedRevision == projectedRevision,
      let range = activeRowsRange,
      range.count == newActiveRows.count,
      range.upperBound <= rows.count,
      zip(rows[range], newActiveRows).allSatisfy({ $0.layoutKey == $1.layoutKey })
    {
      let previous = Array(rows[range])
      rows.replaceSubrange(range, with: newActiveRows)
      for row in newActiveRows { rowByKey[row.layoutKey] = row }
      activeRows = newActiveRows
      return .inPlace(range: range, previousRows: previous)
    }

    let resolution = Self.resolve(
      projectedRows: projectedRows, activeRows: newActiveRows, bottomClearance: bottomClearance)
    activeRows = newActiveRows
    activeRowsRange = resolution.activeRange
    resolvedProjectedRevision = projectedRevision
    return .rebuild(rows: resolution.rows)
  }
}
