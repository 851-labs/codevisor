#if os(macOS)
  import SwiftUI

  public struct SheetFooter<Actions: View>: View {
    private let status: String?
    private let back: (() -> Void)?
    private let actions: Actions

    public init(status: String? = nil, back: (() -> Void)? = nil, @ViewBuilder actions: () -> Actions) {
      self.status = status
      self.back = back
      self.actions = actions()
    }

    public var body: some View {
      HStack(spacing: 12) {
        if let status {
          SheetActivityLabel(status)
        } else if let back {
          Button("Back", action: back)
        }
        Spacer()
        actions
      }
      .controlSize(.large)
      .padding(20)
      .animation(.default, value: status)
    }
  }

  extension View {
    public func sheetFooter<Footer: View>(@ViewBuilder _ footer: () -> Footer) -> some View {
      VStack(spacing: 0) {
        self
        footer()
      }
    }
  }
#endif
