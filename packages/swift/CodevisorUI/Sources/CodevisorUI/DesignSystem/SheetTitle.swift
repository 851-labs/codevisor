#if os(macOS)
  import SwiftUI

  struct SheetTitle<Accessory: View>: View {
    let title: String
    let accessory: Accessory

    var body: some View {
      VStack(alignment: .leading, spacing: 10) {
        Text(title)
          .font(.headline)
          .lineLimit(1)
          .accessibilityAddTraits(.isHeader)
        accessory
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 20)
      .padding(.top, 18)
      .padding(.bottom, hasAccessory ? 12 : 4)
    }

    private var hasAccessory: Bool { Accessory.self != EmptyView.self }
  }

  extension View {
    public func sheetTitle(_ title: String) -> some View {
      sheetTitle(title) { EmptyView() }
    }

    public func sheetTitle<Accessory: View>(
      _ title: String, @ViewBuilder accessory: () -> Accessory
    ) -> some View {
      VStack(spacing: 0) {
        SheetTitle(title: title, accessory: accessory())
        self
      }
      .toolbarVisibility(.hidden, for: .windowToolbar)
      .sheetBackground()
    }
  }
#endif
