import Foundation
import ScreenCaptureKit

@MainActor
final class MovieDevices {
  static let shared = MovieDevices()
  private var loading: [UInt64: Task<Void, Never>] = [:]
  private var sources: [UInt64: MovieSource] = [:]
  private var streams: [UInt64: MovieStream] = [:]

  func receive(_ op: UInt64, _ ticket: UInt64, _ bytes: Data) {
    do {
      switch op {
      case 101, 102: load(ticket, list: op == 101, data: bytes)
      case 103: try start(ticket, data: bytes)
      case 104:
        let duration = try JSONDecoder().decode(Double.self, from: bytes)
        streams[ticket]?.stop(duration: duration)
      case 105: clear(ticket)
      case 106:
        ComputerUseControlStatusItem.shared.apply([])
        for key in Set(loading.keys).union(sources.keys).union(streams.keys) { clear(key) }
      case 107: streams[ticket]?.measure()
      case 108:
        let items = try JSONDecoder().decode([ControlItem].self, from: bytes)
        ControlElements.shared.retain(Set(items.map(\.id)))
        ComputerUseControlStatusItem.shared.apply(items)
      default: break
      }
    } catch { failed(ticket, error) }
  }

  private func clear(_ ticket: UInt64) {
    loading.removeValue(forKey: ticket)?.cancel()
    sources.removeValue(forKey: ticket)
    streams.removeValue(forKey: ticket)?.cancel()
  }

  private func failed(_ ticket: UInt64, _ error: Error) {
    clear(ticket)
    captureReply(ticket, "failed", ["message": error.localizedDescription])
  }

  private struct Choice: Decodable { let window: UInt32?; let display: UInt32? }

  private func load(_ ticket: UInt64, list: Bool, data: Data) {
    loading[ticket] = Task {
      do {
        let content = try await MovieSource.available()
        guard !Task.isCancelled else { return }
        loading.removeValue(forKey: ticket)
        if list {
          captureReply(ticket, "targets", MovieSource.targets(content))
          return
        }
        let choice = try JSONDecoder().decode(Choice.self, from: data)
        let source: MovieSource
        switch (choice.window, choice.display) {
        case (let window?, nil): source = try MovieSource(content: content, windowID: window)
        case (nil, let display?): source = try MovieSource(content: content, displayID: display)
        default: throw MacHostFailure("Expected one recording target.")
        }
        sources[ticket] = source
        captureReply(
          ticket, "source",
          [
            "width": source.size.width, "height": source.size.height, "scale": source.filter.pointPixelScale,
            "title": source.title, "pid": source.pid ?? 0, "app": source.app,
          ])
      } catch {
        if !Task.isCancelled { failed(ticket, error) }
      }
    }
  }

  private struct Output: Decodable {
    let folder: String
    let width: Int
    let height: Int
    let fps: Int
    let cursor: Bool
  }

  private func start(_ ticket: UInt64, data: Data) throws {
    guard let source = sources.removeValue(forKey: ticket) else { throw MacHostFailure("Recording target expired.") }
    let options = try JSONDecoder().decode(Output.self, from: data)
    let directory = URL(fileURLWithPath: options.folder, isDirectory: true)
      .appendingPathComponent("computer-use-recordings", isDirectory: true)
    try FileManager.default.createDirectory(
      at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let url = directory.appendingPathComponent("recording-\(UUID().uuidString).mp4")
    let stream = try MovieStream(
      url: url, width: options.width, height: options.height, fps: options.fps,
      started: { captureReply(ticket, "started") },
      finished: { duration in
        Task { @MainActor in
          guard MovieDevices.shared.streams.removeValue(forKey: ticket) != nil else { return }
          captureReply(ticket, "finished", ["path": url.path, "seconds": duration, "bytes": movieBytes(url)])
        }
      },
      failed: { error in
        Task { @MainActor in MovieDevices.shared.failed(ticket, error) }
      },
      measured: { bytes in captureReply(ticket, "size", ["bytes": bytes]) })
    streams[ticket] = stream
    try stream.start(
      filter: source.filter, width: options.width, height: options.height,
      fps: options.fps, cursor: options.cursor)
  }
}

func movieBytes(_ url: URL) -> Int {
  (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.intValue ?? 0
}
