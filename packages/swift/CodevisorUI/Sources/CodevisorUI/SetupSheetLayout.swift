#if os(macOS)
  import SwiftUI

  public enum SetupSheetWidth: Sendable {
    case regular
    case wide
    case browser

    var points: CGFloat {
      switch self {
      case .regular: 460
      case .wide: 560
      case .browser: 760
      }
    }
  }

  public struct SetupSheetLayout<Content: View, Footer: View>: View {
    private let header: SetupSheetHeader
    private let width: SetupSheetWidth
    private let content: Content
    private let footer: Footer

    public init(
      header: SetupSheetHeader,
      width: SetupSheetWidth = .regular,
      @ViewBuilder content: () -> Content,
      @ViewBuilder footer: () -> Footer
    ) {
      self.header = header
      self.width = width
      self.content = content()
      self.footer = footer()
    }

    public var body: some View {
      VStack(spacing: 20) {
        header
        content
        HStack { footer }
          .controlSize(.large)
      }
      .padding(24)
      .frame(width: width.points)
    }
  }
#endif
