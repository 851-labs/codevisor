#if os(macOS)
  import SwiftUI

  struct SandboxSheetFields<Content: View>: View {
    let errorMessage: String?
    @ViewBuilder let content: Content

    var body: some View {
      VStack(alignment: .leading, spacing: 12) {
        SetupSheetForm { content }
        if let errorMessage {
          SandboxErrorLabel(message: errorMessage)
        }
      }
    }
  }
#endif
