import CodevisorCore
import SwiftUI
import TranscriptKit

public struct TranscriptScrollControls: View {
  private let earlierHistoryCollapse: TranscriptEarlierHistoryCollapse?
  private let disclosure: TranscriptDisclosureStore
  private let showsScrollToBottom: Bool
  private let glassNamespace: Namespace.ID
  private let scrollToBottom: () -> Void

  public init(
    earlierHistoryCollapse: TranscriptEarlierHistoryCollapse?,
    disclosure: TranscriptDisclosureStore,
    showsScrollToBottom: Bool,
    glassNamespace: Namespace.ID,
    scrollToBottom: @escaping () -> Void
  ) {
    self.earlierHistoryCollapse = earlierHistoryCollapse
    self.disclosure = disclosure
    self.showsScrollToBottom = showsScrollToBottom
    self.glassNamespace = glassNamespace
    self.scrollToBottom = scrollToBottom
  }

  public var body: some View {
    HStack(spacing: ComposerGlassStyle.clusterSpacing) {
      if let earlierHistoryCollapse {
        ComposerAccessoryPill(
          Text("Collapse steps"), id: .collapseSteps, in: glassNamespace,
          action: { collapseSteps(earlierHistoryCollapse) }
        ) {
          Image(systemName: "arrow.down.and.line.horizontal.and.arrow.up")
            .fontWeight(.semibold)
        }
        .help("Collapse earlier steps")
      }
      if showsScrollToBottom {
        scrollButton
      }
    }
  }

  private var scrollButton: some View {
    Button(action: scrollToBottom) {
      Image(systemName: "arrow.down")
        .font(.system(size: ComposerAccessoryRow.iconSize, weight: .semibold))
        .foregroundStyle(.secondary)
        #if os(macOS)
          .frame(width: Self.scrollButtonDiameter, height: Self.scrollButtonDiameter)
          .contentShape(Circle())
        #endif
    }
    #if os(macOS)
      .buttonStyle(.plain)
      .contentShape(.focusEffect, Circle())
      .composerGlassSurface(shape: Circle(), id: .scrollToBottom, in: glassNamespace, interactive: true)
    #else
      .buttonStyle(.glass)
      .buttonBorderShape(.circle)
      .controlSize(.large)
      .glassEffectID(ComposerGlassElement.scrollToBottom.rawValue, in: glassNamespace)
      .glassEffectTransition(.materialize)
      .transition(.opacity)
    #endif
    .help("Scroll to bottom")
    .accessibilityLabel("Scroll to bottom")
  }

  #if os(macOS)
    private static let scrollButtonDiameter: CGFloat = 26
  #endif

  private func collapseSteps(_ collapse: TranscriptEarlierHistoryCollapse) {
    collapse {
      disclosure.setExpanded(
        collapse.section.kind.earlierHistoryDisclosureKey(messageID: collapse.section.messageID),
        false
      )
    }
  }
}
