import CodevisorCore
import SwiftUI

#if os(macOS)
  struct FeedComposeChrome: ViewModifier {
    private static let width: CGFloat = 520
    private static let minimumHeight: CGFloat = 120

    let title: String
    let draft: FeedDraft
    let post: () -> Void
    let cancel: () -> Void

    func body(content: Content) -> some View {
      VStack(spacing: 0) {
        content
          .frame(maxWidth: .infinity, minHeight: Self.minimumHeight, alignment: .topLeading)
          .padding(.horizontal, 20)
          .padding(.vertical, 12)
        Divider()
        actions
          .padding(.horizontal, 20)
          .padding(.vertical, 12)
      }
      .sheetTitle(title)
      .frame(width: Self.width)
    }

    private var actions: some View {
      HStack(spacing: 10) {
        FeedMediaPicker(draft: draft)
        Spacer()
        FeedCharacterCount(left: draft.charactersLeft)
          .padding(.trailing, 4)
        Button("Cancel", role: .cancel, action: cancel)
          .keyboardShortcut(.cancelAction)
        Button("Post", action: post)
          .buttonStyle(.borderedProminent)
          .keyboardShortcut(.return, modifiers: .command)
          .disabled(!draft.canPost)
      }
    }
  }
#else
  struct FeedComposeChrome: ViewModifier {
    let title: String
    let draft: FeedDraft
    let post: () -> Void
    let cancel: () -> Void

    func body(content: Content) -> some View {
      NavigationStack {
        ScrollView {
          content
            .padding(.horizontal, FeedLayout.horizontalPadding)
            .padding(.vertical, 8)
        }
        .safeAreaBar(edge: .bottom, spacing: 0) { tools }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Close", systemImage: "xmark", action: cancel)
          }
          SheetConfirmToolbarItem("Post", isEnabled: draft.canPost, isBusy: draft.isPosting, action: post)
        }
      }
    }

    private var tools: some View {
      HStack {
        FeedMediaPicker(draft: draft)
        Spacer()
        FeedCharacterCount(left: draft.charactersLeft)
      }
      .padding(.horizontal, FeedLayout.horizontalPadding)
      .padding(.vertical, 4)
    }
  }
#endif
