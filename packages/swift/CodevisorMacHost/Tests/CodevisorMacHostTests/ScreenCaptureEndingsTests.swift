import Testing

@testable import CodevisorMacHost

@MainActor
struct ScreenCaptureEndingsTests {
  @Test func aNewCaptureWaitsUntilTheLastOnesHaveStopped() async {
    let endings = ScreenCaptureEndings()
    await endings.settled()
    let (gate, open) = AsyncStream<Void>.makeStream()
    var done: [String] = []
    endings.add {
      for await _ in gate { break }
      done.append("first stopped")
    }
    endings.add { done.append("second stopped") }
    let next = Task {
      await endings.settled()
      done.append("next starts")
    }
    await Task.yield()
    #expect(done.isEmpty)
    open.yield()
    await next.value
    #expect(done == ["first stopped", "second stopped", "next starts"])
  }
}
