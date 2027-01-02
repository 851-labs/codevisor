import Testing

@testable import CodevisorMacHost

struct DictationWordsTests {
  private func part(_ text: String, _ start: Double, _ end: Double) -> DictationPart {
    DictationPart(text: text, start: start, end: end)
  }

  @Test func betterTextWaitsUntilTheWordsSpokenAfterItAreKnown() {
    var words = DictationWords()
    words.add(.guess(part("give it one then close", 4.7, 11.4)))
    words.add(.better(part(" Give it 1.", 4.68, 7.98)))
    #expect(words.cutNeeded == 7.98)
    #expect(words.news == .words(settled: "", unsure: "give it one then close"))
    words.add(
      .quick([
        part("give ", 4.7, 5.1), part("it ", 5.1, 5.3), part("one ", 5.3, 8.1), part("then ", 8.1, 8.9),
        part("close", 8.9, 9.4),
      ]))
    #expect(words.cutNeeded == nil)
    #expect(words.news == .words(settled: "Give it 1. then close", unsure: ""))
    words.add(.guess(part(" the window", 9.4, 10)))
    #expect(words.news == .words(settled: "Give it 1. then close", unsure: " the window"))
    words.add(.better(part(" Then close", 8.7, 9.4)))
    #expect(words.news == .words(settled: "Give it 1. Then close", unsure: " the window"))
  }

  @Test func theEndTakesTheBetterTextWithoutWaitingForTheQuickOne() {
    var words = DictationWords()
    words.add(.guess(part("that is all", 0, 1.2)))
    words.add(.better(part("That is all for now.", 0, 1.5)))
    words.end()
    #expect(words.news == .words(settled: "That is all for now.", unsure: ""))
  }

  @Test func whatOnlyTheQuickRecogniserHeardStays() {
    var words = DictationWords()
    words.add(.quick([part("Close ", 0, 0.5), part("it.", 0.5, 1)]))
    words.add(.guess(part(". Thank you", 2, 3)))
    words.end()
    #expect(words.news == .words(settled: "Close it. Thank you", unsure: ""))
  }

  @Test func liveWordsAreCutInAQuietMomentAndNotInsideAWord() {
    var talk = DictationTalk()
    #expect(talk.hear(0.6) == nil)
    talk.read(.guess(part("check it after a rest", 0, 11.8)))
    #expect(talk.hear(0.01) == nil)
    #expect(talk.hear(0.01) == nil)
    talk.read(.better(part("Check it", 0, 7.98)))
    #expect(talk.hear(0.4) == nil)
    #expect(talk.hear(0.01) == nil)
    #expect(talk.hear(0.01) == 7.98)
    #expect(talk.hear(0.01) == nil)
  }

  @Test func aRoomThatIsNeverQuietStillGetsTheBetterText() {
    var talk = DictationTalk()
    talk.read(.guess(part("check it after", 0, 11.8)))
    talk.read(.better(part("Check it", 0, 7.98)))
    let cuts = (0..<200).compactMap { _ in talk.hear(0.3) }
    #expect(cuts == [7.98])
  }

  @Test(arguments: [
    ("Please", " make", "Please make"), ("Please ", "make", "Please make"), ("changed.", ". That", "changed. That"),
    ("changed", ". That", "changed. That"), ("", ", and", "and"), ("設定を", "開いて", "設定を開いて"),
    ("설정을", "열어", "설정을 열어"), ("one", "", "one"),
  ])
  func piecesAreJoinedAsTheLanguageWritesThem(left: String, right: String, whole: String) {
    #expect(DictationText.joined(left, right) == whole)
  }
}
