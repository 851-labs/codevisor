#if os(iOS)
  import CodevisorCore
  import SwiftUI

  struct TranscriptEventSheet: View {
    @Environment(\.dismiss) private var dismiss
    let marker: TranscriptEventMarker

    var body: some View {
      NavigationStack {
        ScrollView {
          VStack(alignment: .leading, spacing: 20) {
            ForEach(Array(marker.events.enumerated()), id: \.offset) { index, event in
              if index > 0 { Divider() }
              TranscriptEventSheetBody(event: event)
            }
          }
          .padding(.horizontal, 20)
          .padding(.bottom, 20)
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Close", systemImage: "xmark", role: .close) { dismiss() }
          }
        }
      }
      .presentationDetents([.medium, .large])
      .presentationDragIndicator(.visible)
    }
  }

  private struct TranscriptEventSheetBody: View {
    let event: TranscriptEvent

    var body: some View {
      if event.kind.isMachineOutput {
        Text(event.body)
          .font(.footnote.monospaced())
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(14)
          .background(.fill.quaternary, in: .rect(cornerRadius: 14))
      } else {
        Text(event.body)
          .font(.body)
          .textSelection(.enabled)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
    }
  }

  extension TranscriptEventKind {
    fileprivate var isMachineOutput: Bool {
      switch self {
      case .plugin, .jobFinished, .backgroundTaskFinished: true
      default: false
      }
    }
  }
#endif
