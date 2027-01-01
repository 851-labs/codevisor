import CodevisorCore
import SwiftUI

#if os(macOS)
  struct FeedComposeChrome: ViewModifier {
    private static let minimumHeight: CGFloat = 96

    let title: String
    let draft: FeedDraft
    let post: () -> Void
    let cancel: () -> Void

    func body(content: Content) -> some View {
      SetupSheetLayout(header: SetupSheetHeader(symbol: nil, title: title), width: .wide) {
        PermissionCard {
          content
            .frame(maxWidth: .infinity, minHeight: Self.minimumHeight, alignment: .topLeading)
            .padding(.vertical, 10)
        }
      } footer: {
        Button("Cancel", role: .cancel, action: cancel)
          .keyboardShortcut(.cancelAction)
          .disabled(draft.isPosting)
        Spacer()
        FeedMediaPicker(draft: draft)
        SheetPrimaryButton("Post", isEnabled: draft.canPost, isBusy: draft.isPosting, action: post)
      }
      .interactiveDismissDisabled(draft.isPosting)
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
            Button("Close", systemImage: "xmark", role: .close, action: cancel)
              .disabled(draft.isPosting)
          }
          SheetConfirmToolbarItem("Post", isEnabled: draft.canPost, isBusy: draft.isPosting, action: post)
        }
      }
      .interactiveDismissDisabled(draft.isPosting)
    }

    private var tools: some View {
      HStack {
        FeedMediaPicker(draft: draft)
        Spacer()
      }
      .padding(.horizontal, FeedLayout.horizontalPadding)
      .padding(.vertical, 8)
    }
  }
#endif
