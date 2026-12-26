import StreamMarkdown
import UIKit

@MainActor
final class TranscriptContainerViewController: UIViewController {
  private var requestedSurface: TranscriptPresentationSurface?

  override func loadView() {
    view = UIView()
    view.backgroundColor = .clear
  }

  func attach(_ surface: TranscriptPresentationSurface) -> TranscriptViewController? {
    let controller = surface.ensureController()
    if controller.parent === self { return controller }
    if requestedSurface === surface, controller.parent != nil { return nil }

    detachController()
    (controller.parent as? TranscriptContainerViewController)?.detachController()
    loadViewIfNeeded()
    requestedSurface = surface
    surface.textAnimationRegistry.prepareForPresentation()
    controller.prepareForPresentationAttachment()
    addChild(controller)
    controller.view.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(controller.view)
    NSLayoutConstraint.activate([
      controller.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      controller.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      controller.view.topAnchor.constraint(equalTo: view.topAnchor),
      controller.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])
    controller.didMove(toParent: self)
    return controller
  }

  func releaseSurface() {
    detachController()
    requestedSurface = nil
  }

  private func detachController() {
    guard let controller = children.first as? TranscriptViewController else { return }
    controller.suspendPresentation()
    controller.willMove(toParent: nil)
    controller.view.removeFromSuperview()
    controller.removeFromParent()
    TranscriptPresentationSurfaceCache.shared.scheduleTrim()
  }
}
