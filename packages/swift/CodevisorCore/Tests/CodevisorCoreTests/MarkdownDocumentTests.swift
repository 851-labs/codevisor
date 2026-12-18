import Foundation
import Testing
@testable import CodevisorCore

@Suite("Markdown document paths and persistence")
struct MarkdownDocumentTests {
  @Test(arguments: [
    (#"C:\Users\Ada\notes.md:15"#, "C:/Users/Ada/notes.md"),
    ("file:///D:/My%20notes/Guide.md", "D:/My notes/Guide.md"),
    (#"..\reference\notes.md"#, "C:/repo/reference/notes.md"),
    ("/guide.md", "C:/guide.md"),
    ("../../../guide.md", "C:/guide.md"),
  ])
  func resolvesWindowsLinks(target: String, expected: String) {
    #expect(MarkdownDocumentPath.resolve(target, relativeTo: #"C:\repo\docs"#) == expected)
  }

  @Test(arguments: [
    #"\\server\share\test.md"#, "file://example.org/share/report.md", "C:relative.md", "https://example.org",
  ])
  func rejectsNetworkAndAmbiguousWindowsLinks(target: String) {
    #expect(MarkdownDocumentPath.resolve(target, relativeTo: #"C:\repo"#) == nil)
  }

  @Test(arguments: [
    ("docs/audit.md", "/workspace/docs/audit.md"),
    ("./docs/../audit.md:42", "/workspace/audit.md"),
    ("audit.md:42:8", "/workspace/audit.md"),
    ("docs/My%20Audit.MD#results", "/workspace/docs/My Audit.MD"),
    ("/tmp/audit.md#L12-L24", "/tmp/audit.md"),
    ("file:///tmp/My%20Audit.md", "/tmp/My Audit.md"),
    ("~/notes/../audit.markdown", "~/audit.markdown"),
  ])
  func resolvesServerPaths(target: String, expected: String) {
    let path = MarkdownDocumentPath.resolve(target, relativeTo: "/workspace")
    #expect(path == expected)
    #expect(path.map(MarkdownDocumentPath.isMarkdown) == true)
  }

  @Test(arguments: ["https://example.com/a.md", "//example.com/a.md", "#results", "mailto:a@b.com"])
  func leavesExternalLinksAlone(target: String) {
    #expect(MarkdownDocumentPath.resolve(target, relativeTo: "/workspace") == nil)
  }

  @Test func resolvesLinksRelativeToDocument() {
    #expect(
      MarkdownDocumentPath.resolve("../guide.md", relativeTo: "/workspace/docs/audits")
        == "/workspace/docs/guide.md"
    )
    #expect(!MarkdownDocumentPath.isMarkdown("/workspace/readme.txt"))
  }

  @Test(arguments: [
    ("---\nname: code-style\ndescription: Rules\n---\n\n# Code style\n", "\n# Code style\n"),
    ("\u{FEFF}---\r\ntitle: A\r\n...\r\nBody", "Body"),
    ("--- \n---\n", ""),
    ("---\nname: unclosed\n\n# Title", "---\nname: unclosed\n\n# Title"),
    ("# Title\n\n---\nname: later\n---\n", "# Title\n\n---\nname: later\n---\n"),
    ("----\nname: rule\n----\n", "----\nname: rule\n----\n"),
  ])
  func removesLeadingFrontmatter(text: String, expected: String) {
    #expect(MarkdownFrontmatter.removing(from: text) == expected)
  }

  @MainActor
  @Test func persistsAndSyncsDocumentIdentity() throws {
    let id = UUID()
    let pane = PaneDescriptorState(
      id: id, kind: .document, name: "Audit.md", terminalKey: id.uuidString,
      documentPath: "/workspace/docs/Audit.md"
    )
    let state = PaneGroupState(panes: [pane], selectedPaneId: id)
    let restored = try JSONDecoder().decode(
      PaneGroupState.self, from: JSONEncoder().encode(state)
    )
    #expect(restored == state)
    let record = ServerPaneMapping.record(
      from: pane, workspaceId: UUID(), createdAt: Date()
    )
    #expect(record.paneType == "file")
    #expect(record.resourceId == "/workspace/docs/Audit.md")
    #expect(ServerPaneMapping.descriptor(from: record) == pane)
  }
}
