import CodevisorUI
import SwiftUI

struct HomeSidebarModePicker: View {
  @Binding var mode: SidebarMode
  let position: HomeSidebarPagePosition

  var body: some View {
    let progress = position.swipeProgress
    SidebarModePicker(mode: selection(during: progress))
      .opacity(progress == nil ? 1 : 0)
      .overlay {
        if let progress {
          swipePreview(progress)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
      }
  }

  private func selection(during progress: CGFloat?) -> Binding<SidebarMode> {
    guard let progress else { return $mode }
    return .constant(progress < 0.5 ? .bots : .code)
  }

  private func swipePreview(_ progress: CGFloat) -> some View {
    HStack(spacing: 0) {
      ForEach(SidebarMode.allCases, id: \.self) { item in
        Text(item.title)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .font(.body)
    .foregroundStyle(.primary)
    .background {
      GeometryReader { geometry in
        let width = geometry.size.width / 2
        Capsule()
          .fill(Color(uiColor: .tertiarySystemFill))
          .padding(4)
          .frame(width: width)
          .padding(.leading, progress * width)
      }
    }
    .glassEffect(in: .capsule)
  }
}
