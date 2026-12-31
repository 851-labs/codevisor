import SwiftUI

struct FeedComposerField: View {
  let prompt: String
  @Binding var text: String
  @Binding var selection: TextSelection?

  #if os(macOS)
    var body: some View {
      TextField(prompt, text: $text, selection: $selection, prompt: Text(prompt), axis: .vertical)
        .textFieldStyle(.plain)
        .lineLimit(1...12)
    }
  #else
    private static let editorInsets = EdgeInsets(top: -8, leading: -5, bottom: -8, trailing: -5)

    var body: some View {
      TextEditor(text: $text, selection: $selection)
        .scrollDisabled(true)
        .scrollContentBackground(.hidden)
        .fixedSize(horizontal: false, vertical: true)
        .padding(Self.editorInsets)
        .background(alignment: .topLeading) { placeholder }
        .accessibilityLabel(prompt)
    }

    @ViewBuilder private var placeholder: some View {
      if text.isEmpty {
        Text(prompt)
          .foregroundStyle(.placeholder)
          .accessibilityHidden(true)
      }
    }
  #endif
}
