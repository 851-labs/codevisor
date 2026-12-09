import AppKit
import CodevisorCore
import CodevisorUI
import Testing
@testable import TranscriptSurface

@Suite("A chat screen keeps its transcript mounted")
@MainActor
struct TranscriptPresentationMountTests {
  @Test("A transcript taken down before it was ready stays mounted for the screen showing it")
  func takingDownBeforeReadyKeepsTheMount() {
    let surface = TranscriptPresentationSurface(controller: controller())
    let container = NativeTranscriptView.SurfaceContainerView()
    container.presentationSurface = surface
    container.addSubview(surface.ensureScrollView())
    var mounted = MountedTranscript()
    mounted.mount(surface)

    container.releaseSurface()

    #expect(mounted.shows(surface))
  }

  @Test("A screen that mounted one chat's transcript waits again for another chat's")
  func mountDoesNotCarryOverToAnotherTranscript() {
    let first = TranscriptPresentationSurface(controller: controller())
    let second = TranscriptPresentationSurface(controller: controller())
    var mounted = MountedTranscript()

    mounted.mount(first)

    #expect(!mounted.shows(second))
  }

  @Test("A transcript that already rendered shows without waiting")
  func renderedTranscriptShowsAtOnce() {
    let surface = TranscriptPresentationSurface(controller: controller())
    surface.presentation.isInitialTranscriptReady = true

    #expect(MountedTranscript().shows(surface))
  }

  @Test("An evicted transcript is not ready next time, and stays mounted for the screen showing it")
  func evictionForgetsReadinessOnly() {
    let surface = TranscriptPresentationSurface(controller: controller())
    _ = surface.ensureScrollView()
    surface.presentation.isInitialTranscriptReady = true
    var mounted = MountedTranscript()
    mounted.mount(surface)

    surface.prepareForEviction()

    #expect(!surface.presentation.isInitialTranscriptReady)
    #expect(mounted.shows(surface))
    #expect(!MountedTranscript().shows(surface))
  }

  @Test("A transcript set aside stays in its container, hidden, until it is released")
  func setAsideKeepsTheTranscriptHidden() {
    let surface = TranscriptPresentationSurface(controller: controller())
    let container = NativeTranscriptView.SurfaceContainerView()
    let scrollView = surface.ensureScrollView()
    container.presentationSurface = surface
    container.addSubview(scrollView)

    container.setSurfaceAside()

    #expect(scrollView.superview === container)
    #expect(scrollView.isHidden)
    #expect(container.presentationSurface == nil)

    container.releaseSurface()

    #expect(scrollView.superview == nil)
  }

  @Test("A transcript set aside in a window counts as detached and can be evicted")
  func setAsideTranscriptCanBeEvicted() {
    let window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 400, height: 300), styleMask: [.titled], backing: .buffered, defer: true)
    let surface = TranscriptPresentationSurface(controller: controller())
    let container = NativeTranscriptView.SurfaceContainerView()
    window.contentView = container
    let scrollView = surface.ensureScrollView()
    container.presentationSurface = surface
    container.addSubview(scrollView)

    #expect(surface.isAttachedToWindow)

    container.setSurfaceAside()

    #expect(!surface.isAttachedToWindow)

    surface.prepareForEviction()

    #expect(surface.existingScrollView == nil)
    #expect(scrollView.superview == nil)
  }

  private func controller() -> SessionController {
    SessionController(
      project: .fromFolder(URL(fileURLWithPath: "/tmp/transcript-presentation-mount-tests")),
      configCache: ConfigOptionCache(store: InMemoryStore())
    )
  }
}
