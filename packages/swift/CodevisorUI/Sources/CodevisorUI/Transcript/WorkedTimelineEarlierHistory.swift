import CodevisorCore
import SwiftUI
import TranscriptKit

struct WorkedTimelineEarlierHistory: View {
  let count: Int
  let itemID: String?
  let messageID: UUID
  let kind: TranscriptWorkedSectionKind

  @Environment(\.transcriptController) private var controller
  @State private var isHovering = false
  @Environment(\.transcriptDisclosure) private var disclosureStore
  @Environment(\.transcriptPerformAnchoredDisclosureChange) private var performAnchoredDisclosureChange
  @Environment(\.transcriptInvalidateRowMeasurement) private var invalidateRowMeasurement

  var body: some View {
    if count > 0 || itemID != nil {
      WorkedTimelineRail(
        isFirst: true, isLast: false,
        onHeaderHover: { isHovering = $0 },
        onHeaderTap: reveal
      ) {
        ToolIconGlyph(symbol: "ellipsis")
          .foregroundStyle(isHovering ? .primary : .secondary)
      } line: {
        Text(title)
          .foregroundStyle(isHovering ? .primary : .secondary)
          .lineLimit(1)
          .frame(maxWidth: .infinity, alignment: .leading)
      } expanded: {
        EmptyView()
      }
    }
  }

  private var title: String {
    if itemID != nil { return "Show earlier steps" }
    return count == 1 ? "Show 1 earlier step" : "Show \(count) earlier steps"
  }

  private func reveal() {
    if let itemID { controller?.loadEarlierActivity(itemID) }
    let store = disclosureStore ?? .previews
    let change = {
      store.setExpanded(kind.earlierHistoryDisclosureKey(messageID: messageID), true)
      invalidateRowMeasurement?()
    }
    performAnchoredDisclosureChange?(change) ?? change()
  }
}
