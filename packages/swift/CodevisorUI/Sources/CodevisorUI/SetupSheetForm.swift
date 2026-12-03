#if os(macOS)
  import SwiftUI

  public struct SetupSheetForm<Content: View>: View {
    private let content: Content

    public init(@ViewBuilder content: () -> Content) {
      self.content = content()
    }

    public var body: some View {
      Form { content }
        .formStyle(.grouped)
        .setupSheetFormFitting()
    }
  }
#endif
