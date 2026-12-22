import CodevisorClient
import CodevisorCore
import CoreGraphics
import Foundation
import Testing
@testable import CodevisorUI

@MainActor
@Suite("Attachment preview retries")
struct AttachmentImageStoreRetryTests {
  private let file = PreviewFile(
    source: .attachment(fileId: "image"), name: "image.png", mimeType: "image/png", kind: .image)

  @Test("A preview that fails to load is fetched again until it arrives")
  func retriesTemporaryFailures() async throws {
    let script = FetchScript([.failure(URLError(.networkConnectionLost)), .failure(URLError(.timedOut))])
    let store = makeStore(script)

    let preview = await store.image(for: file)

    #expect(preview != nil)
    #expect(await script.calls == 3)
  }

  @Test("A preview the server refuses is not fetched again")
  func stopsOnRefusal() async {
    let script = FetchScript([.failure(CodevisorServerClientError.httpStatus(422, ""))])
    let store = makeStore(script)

    let preview = await store.image(for: file)

    #expect(preview == nil)
    #expect(await script.calls == 1)
  }

  @Test("An empty model uses the file fallback without requesting an image preview or retrying")
  func emptyModel() async {
    let model = PreviewFile(
      source: .attachment(fileId: "part"), name: "Part", mimeType: "model/gltf-binary", kind: .file)
    let previews = FetchScript([])
    let content = FetchScript([.success(Data())])
    let store = AttachmentImageStore(
      namespace: "empty-model", fetch: { _ in try await content.next() },
      fetchPreview: { _ in try await previews.next() }, version: { _ in "empty" })

    #expect(await store.image(for: model) == nil)
    #expect(await content.calls == 1)
    #expect(await previews.calls == 0)
  }

  @Test("Retrying stops when the caller goes away")
  func stopsWhenCancelled() async {
    let script = FetchScript(Array(repeating: .failure(URLError(.notConnectedToInternet)), count: 10_000))
    let store = makeStore(script)

    let load = Task { await store.image(for: file) }
    await script.waitForCalls(2)
    load.cancel()

    #expect(await load.value == nil)
  }

  private func makeStore(_ script: FetchScript) -> AttachmentImageStore {
    AttachmentImageStore(
      namespace: "retry-test-\(UUID().uuidString)",
      fetch: { _ in try await script.next() },
      fetchPreview: { _ in try await script.next() },
      version: { _ in nil },
      backoff: AttachmentPreviewBackoff(first: .milliseconds(1), longest: .milliseconds(2))
    )
  }
}

private actor FetchScript {
  private var steps: [Result<Data, any Error>]
  private(set) var calls = 0

  init(_ failures: [Result<Data, any Error>]) {
    steps = failures
  }

  func next() throws -> Data {
    calls += 1
    guard !steps.isEmpty else { return try Self.pixel() }
    return try steps.removeFirst().get()
  }

  func waitForCalls(_ count: Int) async {
    while calls < count { await Task.yield() }
  }

  private static func pixel() throws -> Data {
    let context = try #require(
      CGContext(
        data: nil, width: 2, height: 1, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    let image = try #require(context.makeImage())
    return try #require(AttachmentPreviewCodec.pngData(for: AttachmentPreviewCodec.osImage(image)))
  }
}
