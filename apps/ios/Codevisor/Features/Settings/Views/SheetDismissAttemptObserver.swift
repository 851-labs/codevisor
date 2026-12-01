import SwiftUI
import UIKit

struct SheetDismissAttemptObserver: UIViewControllerRepresentable {
  let onAttempt: () -> Void

  func makeUIViewController(context: Context) -> Observer {
    Observer(onAttempt: onAttempt)
  }

  func updateUIViewController(_ observer: Observer, context: Context) {
    observer.onAttempt = onAttempt
  }

  final class Observer: UIViewController, UIAdaptivePresentationControllerDelegate {
    var onAttempt: () -> Void
    nonisolated(unsafe) private weak var original: (any UIAdaptivePresentationControllerDelegate)?

    init(onAttempt: @escaping () -> Void) {
      self.onAttempt = onAttempt
      super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    override func viewDidAppear(_ animated: Bool) {
      super.viewDidAppear(animated)
      guard let presentation = presentedRoot?.presentationController, presentation.delegate !== self else { return }
      original = presentation.delegate
      presentation.delegate = self
    }

    func presentationControllerDidAttemptToDismiss(_ presentation: UIPresentationController) {
      onAttempt()
      original?.presentationControllerDidAttemptToDismiss?(presentation)
    }

    func presentationControllerShouldDismiss(_ presentation: UIPresentationController) -> Bool {
      original?.presentationControllerShouldDismiss?(presentation) ?? true
    }

    func presentationControllerWillDismiss(_ presentation: UIPresentationController) {
      original?.presentationControllerWillDismiss?(presentation)
    }

    func presentationControllerDidDismiss(_ presentation: UIPresentationController) {
      original?.presentationControllerDidDismiss?(presentation)
    }

    nonisolated override func responds(to selector: Selector!) -> Bool {
      super.responds(to: selector) || (original?.responds(to: selector) ?? false)
    }

    nonisolated override func forwardingTarget(for selector: Selector!) -> Any? {
      original?.responds(to: selector) == true ? original : super.forwardingTarget(for: selector)
    }

    private var presentedRoot: UIViewController? {
      var controller: UIViewController = self
      while let parent = controller.parent { controller = parent }
      return controller
    }
  }
}
