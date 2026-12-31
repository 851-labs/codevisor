import SwiftUI

#if os(macOS)
  struct FeedSelectableText: NSViewRepresentable {
    let text: AttributedString
    let click: (() -> Void)?
    let follow: (URL) -> Bool

    func makeNSView(context: Context) -> FeedTextView {
      let view = FeedTextView.make()
      view.delegate = context.coordinator
      return view
    }

    func updateNSView(_ view: FeedTextView, context: Context) {
      context.coordinator.follow = follow
      view.click = click
      view.show(text)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: FeedTextView, context: Context) -> CGSize? {
      guard let width = proposal.width, width.isFinite, width > 0 else { return nil }

      return CGSize(width: width, height: nsView.height(forWidth: width))
    }

    func makeCoordinator() -> FeedLinkCoordinator { FeedLinkCoordinator() }
  }

  final class FeedLinkCoordinator: NSObject, NSTextViewDelegate {
    var follow: (URL) -> Bool = { _ in false }

    func textView(_ textView: NSTextView, clickedOnLink link: Any, at charIndex: Int) -> Bool {
      (textView as? FeedTextView)?.clickWasOnLink()
      guard let url = link as? URL else { return false }

      return follow(url)
    }
  }
#else
  struct FeedSelectableText: UIViewRepresentable {
    let text: AttributedString
    let click: (() -> Void)?
    let follow: (URL) -> Bool

    func makeUIView(context: Context) -> FeedTextView {
      let view = FeedTextView.make()
      view.delegate = context.coordinator
      return view
    }

    func updateUIView(_ view: FeedTextView, context: Context) {
      context.coordinator.follow = follow
      view.tapped = click
      view.show(text)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: FeedTextView, context: Context) -> CGSize? {
      guard let width = proposal.width, width.isFinite, width > 0 else { return nil }

      let fitting = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
      return CGSize(width: width, height: ceil(fitting.height))
    }

    func makeCoordinator() -> FeedLinkCoordinator { FeedLinkCoordinator() }
  }

  final class FeedLinkCoordinator: NSObject, UITextViewDelegate {
    var follow: (URL) -> Bool = { _ in false }

    func textView(
      _ textView: UITextView, primaryActionFor textItem: UITextItem, defaultAction: UIAction
    ) -> UIAction? {
      guard case let .link(url) = textItem.content else { return defaultAction }

      return UIAction { [follow] _ in
        if !follow(url) { UIApplication.shared.open(url) }
      }
    }
  }
#endif
