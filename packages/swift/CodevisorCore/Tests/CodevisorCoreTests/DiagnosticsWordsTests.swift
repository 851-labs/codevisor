import CodevisorCore
import Testing

@Suite("DiagnosticsWords")
struct DiagnosticsWordsTests {
  @Test(
    "Keeps only our own words of an error",
    arguments: [
      ("new version damaged_data", "new version damaged_data"),
      ("connect ECONNREFUSED 192.168.7.42:443", "ECONNREFUSED"),
      ("API Error: 529 overloaded_error: Merger with Norrland Bank", "overloaded_error, overloaded, HTTP 529"),
      ("codex exited with code 137 in /home/maren/plan", "exit 137"),
      ("Maren Lindqvist's plan for the board", "other"),
      ("", "other"),
    ]
  )
  func knownWords(said: String, expected: String) {
    #expect(DiagnosticsWords.known(in: said) == expected)
  }

  @Test("Names only the system's own exceptions")
  func exceptionTypes() {
    #expect(DiagnosticsWords.knownExceptionType("EXC_BAD_ACCESS") == "EXC_BAD_ACCESS")
    #expect(DiagnosticsWords.knownExceptionType("Maren") == "Exception")
  }
}
