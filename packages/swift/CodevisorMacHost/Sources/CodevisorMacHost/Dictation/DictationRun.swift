enum DictationHeard: Sendable {
  case sound(DictationSound)
  case failed(DictationFailure)
}

protocol DictationMicrophone: Sendable {
  func ask() async throws(DictationFailure)
  func open(_ hear: @escaping @Sendable (DictationHeard) -> Void)
  func close(_ closed: @escaping @Sendable () -> Void)
}

protocol DictationRecogniser: Sendable {
  func prepare(_ fetching: @escaping @Sendable (Double) -> Void) async throws(DictationFailure)
  func start(_ tell: @escaping @Sendable (DictationEvent) -> Void)
  func hear(_ sound: DictationSound)
  func cut(at moment: Double)
  func finish()
  func stop()
}

final class DictationRun: Sendable {
  private let microphone: any DictationMicrophone
  private let recogniser: any DictationRecogniser
  private let tell: @Sendable (DictationNews) -> Void
  private let events: AsyncStream<DictationEvent>.Continuation

  init(
    microphone: any DictationMicrophone, recogniser: any DictationRecogniser,
    tell: @escaping @Sendable (DictationNews) -> Void
  ) {
    self.microphone = microphone
    self.recogniser = recogniser
    self.tell = tell
    let (stream, events) = AsyncStream.makeStream(of: DictationEvent.self)
    self.events = events
    Task(priority: .userInitiated) { await follow(stream) }
    Task(priority: .userInitiated) { await ask() }
  }

  func finish() { events.yield(.finish) }

  func cancel() { events.yield(.cancel) }

  private func follow(_ stream: AsyncStream<DictationEvent>) async {
    var stage = DictationStage.asking
    for await event in stream {
      stage.on(event).forEach(perform)
      if stage == .over { return }
    }
  }

  private func perform(_ step: DictationStep) {
    switch step {
    case .prepare: Task(priority: .userInitiated) { await prepare() }
    case .openMicrophone:
      recogniser.start { [events] in events.yield($0) }
      microphone.open(hear)
    case .cut(let moment): recogniser.cut(at: moment)
    case .closeMicrophone: microphone.close { [recogniser] in recogniser.finish() }
    case .stop:
      microphone.close {}
      recogniser.stop()
    case .tell(let news): tell(news)
    }
  }

  private func ask() async {
    do throws(DictationFailure) {
      try await microphone.ask()
      events.yield(.allowed)
    } catch {
      events.yield(.failed(error))
    }
  }

  private func prepare() async {
    do throws(DictationFailure) {
      try await recogniser.prepare { [events] in events.yield(.fetching($0)) }
      events.yield(.ready)
    } catch {
      events.yield(.failed(error))
    }
  }

  private func hear(_ heard: DictationHeard) {
    switch heard {
    case .sound(let sound):
      recogniser.hear(sound)
      events.yield(.opened)
      events.yield(.loud(sound.level))
    case .failed(let why): events.yield(.failed(why))
    }
  }
}
