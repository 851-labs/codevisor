import CodevisorCore
import SwiftUI

#if os(macOS)
  struct FeedComposeChrome: ViewModifier {
    private static let width: CGFloat = 600
    private static let cornerRadius: CGFloat = 20
    private static let topInset: CGFloat = 56
    private static let margin: CGFloat = 32
    private static let tallestShare: CGFloat = 0.6
    private static let padding: CGFloat = 16

    let title: String
    let editor: FeedEditor
    @Binding var asksToDiscard: Bool
    let post: () -> Void
    let cancel: () -> Void
    let discard: () -> Void
    @State private var contentHeight: CGFloat = 0

    func body(content: Content) -> some View {
      GeometryReader { window in
        ZStack(alignment: .top) {
          Color.black.opacity(0.4)
            .contentShape(.rect)
            .onTapGesture(perform: cancel)
            .accessibilityHidden(true)
          panel(content)
            .frame(maxWidth: Self.width, maxHeight: window.size.height * Self.tallestShare, alignment: .top)
            .padding(.top, Self.topInset)
            .padding(.horizontal, Self.margin)
        }
      }
      .ignoresSafeArea()
      .discardsFeedPost(asking: $asksToDiscard, discard: discard)
    }

    private func panel(_ content: Content) -> some View {
      VStack(spacing: 0) {
        closeButton
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(12)
        ScrollView {
          content
            .padding(.horizontal, Self.padding)
            .padding(.bottom, 12)
            .onGeometryChange(for: CGFloat.self, of: \.size.height) { contentHeight = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(maxHeight: contentHeight)
        Divider()
          .padding(.horizontal, Self.padding)
        tools
      }
      .background {
        Color.clear
          .themedSurface(.popover, in: shape)
          .shadow(color: .black.opacity(0.3), radius: 30, y: 12)
      }
      .overlay { shape.strokeBorder(.separator) }
      .contentShape(shape)
      .accessibilityElement(children: .contain)
      .accessibilityLabel(title)
      .accessibilityAddTraits(.isModal)
    }

    private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: Self.cornerRadius) }

    private var closeButton: some View {
      Button(action: cancel) {
        Image(systemName: "xmark")
          .font(.system(size: 12, weight: .semibold))
          .frame(width: 28, height: 28)
          .background(.fill.tertiary, in: .circle)
      }
      .buttonStyle(HoverIconButtonStyle())
      .disabled(editor.draft.isPosting)
      .help("Close")
      .accessibilityLabel("Close")
    }

    private var tools: some View {
      HStack(spacing: 4) {
        FeedComposeTools(editor: editor)
        Spacer()
        FeedPostButton(draft: editor.draft, post: post)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 10)
    }
  }
#else
  struct FeedComposeChrome: ViewModifier {
    let title: String
    let editor: FeedEditor
    @Binding var asksToDiscard: Bool
    let post: () -> Void
    let cancel: () -> Void
    let discard: () -> Void

    func body(content: Content) -> some View {
      NavigationStack {
        ScrollView {
          content
            .padding(.horizontal, FeedLayout.horizontalPadding)
            .padding(.vertical, 8)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) { tools }
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Close", systemImage: "xmark", role: .close, action: cancel)
              .disabled(editor.draft.isPosting)
              .discardsFeedPost(asking: $asksToDiscard, discard: discard)
          }
          ToolbarItem(placement: .confirmationAction) { FeedPostButton(draft: editor.draft, post: post) }
            .sharedBackgroundVisibility(.hidden)
        }
      }
      .accessibilityLabel(title)
      .interactiveDismissDisabled(!editor.draft.isEmpty)
    }

    private var tools: some View {
      VStack(spacing: 0) {
        Divider()
        HStack(spacing: 4) {
          FeedComposeTools(editor: editor)
          Spacer()
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
      }
      .background(.background)
    }
  }
#endif

extension View {
  fileprivate func discardsFeedPost(asking: Binding<Bool>, discard: @escaping () -> Void) -> some View {
    confirmationDialog("Discard this post?", isPresented: asking, titleVisibility: .visible) {
      Button("Discard", role: .destructive, action: discard)
      Button("Keep Editing", role: .cancel) {}
    } message: {
      Text("What you wrote will be lost.")
    }
  }
}
