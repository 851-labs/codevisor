import CoreMedia
import CoreVideo
import Foundation
import OSLog
import ScreenCaptureKit

func appPreviewSize(window: CGSize, scale: CGFloat) -> CGSize {
  let longest = max(window.width, window.height) * scale
  guard longest.isFinite, longest > 0 else { return CGSize(width: 640, height: 360) }
  let reduction = scale * min(1, AppPreviewCapture.maximumDimension / longest)
  func even(_ value: CGFloat) -> CGFloat { CGFloat(max(2, Int((value * reduction).rounded(.down)) & ~1)) }
  return CGSize(width: even(window.width), height: even(window.height))
}

@MainActor
final class AppPreviewCapture {
  nonisolated static let maximumDimension: CGFloat = 1920
  private static let logger = Logger(subsystem: "com.851labs.codevisor", category: "computer-use")

  private enum Phase {
    case off
    case starting(CGWindowID, Task<Void, Never>)
    case running(CGWindowID, SCStream, watching: Task<Void, Never>)
  }

  let frames = AppPreviewFrames()
  private let resized: (CGSize) -> Void
  private let queue = DispatchQueue(label: "codevisor.computer-use.preview", qos: .utility)
  private var phase: Phase = .off
  private(set) var size = CGSize(width: 640, height: 360)

  init(resized: @escaping (CGSize) -> Void) { self.resized = resized }

  func show(_ window: CGWindowID) {
    switch phase {
    case .starting(window, _), .running(window, _, _): return
    default: break
    }
    stop()
    phase = .starting(window, Task { await start(window) })
  }

  func stop() {
    switch phase {
    case .off: break
    case .starting(_, let task): task.cancel()
    case .running(_, let stream, let watching):
      watching.cancel()
      Task { try? await stream.stopCapture() }
    }
    phase = .off
  }

  private func start(_ window: CGWindowID) async {
    do {
      let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
      try Task.checkCancellation()
      guard let target = content.windows.first(where: { $0.windowID == window }) else {
        phase = .off
        return
      }
      let filter = SCContentFilter(desktopIndependentWindow: target)
      let scale = max(1, CGFloat(filter.pointPixelScale))
      change(to: appPreviewSize(window: target.frame.size, scale: scale))
      let stream = SCStream(filter: filter, configuration: configuration(), delegate: nil)
      try stream.addStreamOutput(frames, type: .screen, sampleHandlerQueue: queue)
      try await stream.startCapture()
      guard !Task.isCancelled else {
        try? await stream.stopCapture()
        return
      }
      phase = .running(window, stream, watching: Task { await watch(window, stream, scale: scale) })
    } catch {
      guard !Task.isCancelled else { return }
      phase = .off
      Self.logger.error("No live view of window \(window): \(error.localizedDescription, privacy: .public)")
    }
  }

  private func watch(_ window: CGWindowID, _ stream: SCStream, scale: CGFloat) async {
    while !Task.isCancelled {
      do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
      guard let now = Self.windowSize(window) else { continue }
      let wanted = appPreviewSize(window: now, scale: scale)
      guard wanted != size else { continue }
      change(to: wanted)
      try? await stream.updateConfiguration(configuration())
    }
  }

  private func change(to next: CGSize) {
    size = next
    resized(next)
  }

  private func configuration() -> SCStreamConfiguration {
    let configuration = SCStreamConfiguration()
    configuration.width = Int(size.width)
    configuration.height = Int(size.height)
    configuration.minimumFrameInterval = CMTime(value: 1, timescale: AppPreviewPeer.framesPerSecond)
    configuration.queueDepth = 5
    configuration.showsCursor = false
    configuration.capturesAudio = false
    configuration.scalesToFit = true
    configuration.ignoreShadowsSingleWindow = true
    configuration.pixelFormat = kCVPixelFormatType_32BGRA
    return configuration
  }

  private static func windowSize(_ window: CGWindowID) -> CGSize? {
    let all = CGWindowListCopyWindowInfo([.optionIncludingWindow], window) as? [[String: Any]]
    guard let bounds = all?.first?[kCGWindowBounds as String] as? NSDictionary else { return nil }
    return CGRect(dictionaryRepresentation: bounds)?.size
  }
}
