import CoreVideo
import Foundation
import ScreenSharing

final class SimulatorOwnPane: SimulatorFrameSink, @unchecked Sendable {
  enum Turn: UInt64 { case quiet, news, closed }

  enum End: Equatable {
    case nothingToView
    case failed(String)

    var text: String {
      switch self {
      case .nothingToView: "nothing-to-view"
      case .failed(let why): "failed " + why
      }
    }
  }

  private struct News {
    var picture: CVPixelBuffer?
    var state: Data?
    var end: Data?
    var isEmpty: Bool { picture == nil && state == nil && end == nil }
  }

  let udid: String
  private let condition = NSCondition()
  private var news = News()
  private var isNew = false
  private var closed = false

  init(udid: String) { self.udid = udid }

  var isOpen: Bool { condition.withLock { !closed } }

  @MainActor func prepare(size: CGSize) {}

  func push(_ frame: ScreenSharingVideoFrame) { tell { $0.picture = frame.pixelBuffer } }

  func show(_ state: ScreenSharingSimulatorState) {
    guard let data = try? ScreenSharingSimulatorMessage.state(state).encoded() else { return }
    tell { $0.state = data }
  }

  func end(_ why: End) { tell { $0.end = Data(why.text.utf8) } }

  func close() {
    condition.withLock {
      closed = true
      news = News()
      condition.broadcast()
    }
  }

  private func tell(_ change: (inout News) -> Void) {
    condition.withLock {
      guard !closed else { return }
      change(&news)
      isNew = true
      condition.signal()
    }
  }

  func wait(milliseconds: Int) -> Turn {
    condition.lock()
    defer { condition.unlock() }
    let deadline = Date(timeIntervalSinceNow: Double(milliseconds) / 1000)
    while !isNew, !closed, condition.wait(until: deadline) {}
    if closed { return .closed }
    defer { isNew = false }
    return isNew ? .news : .quiet
  }

  func takePicture() -> CVPixelBuffer? {
    condition.withLock {
      defer { news.picture = nil }
      return news.picture
    }
  }

  func takeState(ofSize size: Int?) -> Data { take(\.state, ofSize: size) }

  func takeEnd(ofSize size: Int?) -> Data { take(\.end, ofSize: size) }

  private func take(_ part: WritableKeyPath<News, Data?>, ofSize size: Int?) -> Data {
    condition.withLock {
      guard let data = news[keyPath: part] else { return Data() }
      if size == data.count { news[keyPath: part] = nil }
      return data
    }
  }
}
