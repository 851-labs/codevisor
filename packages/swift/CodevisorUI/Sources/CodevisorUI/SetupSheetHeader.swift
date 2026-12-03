#if os(macOS)
  import SwiftUI

  public struct SetupSheetHeader: View {
    private let symbol: String?
    private let title: String
    private let subtitle: String?
    private let icon: AnyView?

    public init(symbol: String?, title: String, subtitle: String? = nil, icon: AnyView? = nil) {
      self.symbol = symbol
      self.title = title
      self.subtitle = subtitle
      self.icon = icon
    }

    public var body: some View {
      VStack(spacing: 10) {
        SetupSheetHeaderIcon(symbol: symbol, icon: icon)
        VStack(spacing: 4) {
          Text(title)
            .font(.title3.weight(.semibold))
            .multilineTextAlignment(.center)
          if let subtitle {
            Text(subtitle)
              .font(.callout)
              .foregroundStyle(.secondary)
              .multilineTextAlignment(.center)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
      }
    }
  }

  private struct SetupSheetHeaderIcon: View {
    let symbol: String?
    let icon: AnyView?

    var body: some View {
      if let icon {
        icon
      } else if let symbol {
        Image(systemName: symbol)
          .font(.system(size: 30, weight: .medium))
          .symbolRenderingMode(.hierarchical)
          .foregroundStyle(.secondary)
          .contentTransition(.symbolEffect(.replace))
          .accessibilityHidden(true)
      }
    }
  }
#endif
