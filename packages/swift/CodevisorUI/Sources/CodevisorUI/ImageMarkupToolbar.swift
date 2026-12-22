import SwiftUI

struct ImageMarkupToolbar: View {
  let markup: ImageMarkup

  #if os(iOS)
    private let side: CGFloat = 44
  #else
    private let side: CGFloat = 32
  #endif

  var body: some View {
    ViewThatFits(in: .horizontal) {
      row { swatches }
      row { colorMenu }
    }
    .buttonStyle(.plain)
    .padding(.vertical, 8)
    .padding(.horizontal, 8)
    .frame(maxWidth: .infinity)
    .background(.bar)
  }

  private func row(@ViewBuilder colors: () -> some View) -> some View {
    HStack(spacing: markup.isModel ? 1 : 5) {
      HStack(spacing: 0) {
        if markup.isModel {
          control("Move Model", symbol: "rotate.3d", selected: markup.isMoving) {
            markup.isMoving.toggle()
          }
        }
        ForEach(ImageMarkupStroke.Tool.allCases, id: \.self) { tool in
          control(tool.rawValue, symbol: tool.symbol, selected: !markup.isMoving && markup.tool == tool) {
            markup.isMoving = false
            markup.tool = tool
          }
        }
      }
      Divider().frame(height: 20)
      colors()
      Divider().frame(height: 20)
      HStack(spacing: 0) {
        control("Undo", symbol: "arrow.uturn.backward", action: markup.undo).disabled(!markup.canUndo)
        control("Redo", symbol: "arrow.uturn.forward", action: markup.redo).disabled(!markup.canRedo)
      }
    }
    .fixedSize()
  }

  private func control(
    _ title: String, symbol: String, selected: Bool = false, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      Image(systemName: symbol)
        .font(.body.weight(.medium))
        .foregroundStyle(selected ? Color.accentColor : Color.primary)
        .frame(width: side, height: side)
        .background(.tint.opacity(selected ? 0.16 : 0), in: RoundedRectangle(cornerRadius: 9))
        .contentShape(Rectangle())
    }
    .accessibilityLabel(title)
    .accessibilityAddTraits(selected ? .isSelected : [])
    .help(title)
  }

  private var swatches: some View {
    HStack(spacing: 0) {
      ForEach(ImageMarkupStroke.Ink.allCases, id: \.self) { ink in
        Button {
          markup.ink = ink
        } label: {
          swatch(ink)
        }
        .accessibilityLabel(ink.rawValue.capitalized)
        .accessibilityAddTraits(ink == markup.ink ? .isSelected : [])
        .help(ink.rawValue.capitalized)
      }
    }
  }

  private var colorMenu: some View {
    Menu {
      ForEach(ImageMarkupStroke.Ink.allCases, id: \.self) { ink in
        Button {
          markup.ink = ink
        } label: {
          Label(ink.rawValue.capitalized, systemImage: "circle.fill")
            .tint(Color(cgColor: ink.color))
        }
      }
    } label: {
      swatch(markup.ink)
    }
    .menuIndicator(.hidden)
    .accessibilityLabel("Color")
    .accessibilityValue(markup.ink.rawValue.capitalized)
  }

  private func swatch(_ ink: ImageMarkupStroke.Ink) -> some View {
    Circle()
      .fill(Color(cgColor: ink.color))
      .strokeBorder(.primary.opacity(0.2), lineWidth: 0.5)
      .frame(width: 18, height: 18)
      .padding(3)
      .overlay {
        if ink == markup.ink { Circle().strokeBorder(.primary, lineWidth: 1.5) }
      }
      .frame(width: side, height: side)
      .contentShape(Rectangle())
  }
}
