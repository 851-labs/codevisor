import Foundation
import Testing

@testable import CodevisorUI

struct FileHTMLPreviewAddressTests {
  private let address = FileHTMLPreviewAddress(document: "/work/site/index.html", rootPath: "/work/app")

  @Test("Pages read files next to them and inside the workspace, and nothing else")
  func scope() {
    #expect(address.files(for: "/work/site/style.css").first == "/work/site/style.css")
    #expect(address.files(for: "/work/site/img/logo.png").first == "/work/site/img/logo.png")
    #expect(address.files(for: "/work/app/shared.css").first == "/work/app/shared.css")
    for outside in ["/work/other/secret.txt", "/work/site-old/style.css", "/etc/hosts"] {
      #expect(address.files(for: outside) == ["/work/site" + outside, "/work/app" + outside])
    }
  }

  @Test("Paths from the site root are looked up beside the page, then in the workspace")
  func siteRoot() {
    #expect(address.files(for: "/images/logo.png") == ["/work/site/images/logo.png", "/work/app/images/logo.png"])
  }

  @Test("A page that hasn't been sent yet can be shown but reads nothing else")
  func deviceFile() {
    let draft = FileDeviceLocation(url: URL(fileURLWithPath: "/Users/me/draft.html"), name: "draft.html")
    let address = FileHTMLPreviewAddress(document: draft.target, rootPath: "/work/app")

    #expect(address.isPage(address.pageURL))
    #expect(address.files(for: "/Users/me/style.css").isEmpty)
  }

  @Test("Encoded dot segments can't climb out of the page's folder")
  func dotSegments() throws {
    let escape = try #require(URL(string: "codevisor-file://preview/work/site/..%2F..%2Fetc/hosts"))

    #expect(FileHTMLPreviewAddress.path(of: escape) == nil)
  }

  @Test func windowsPreviewKeepsDriveAndChecksBothSeparators() throws {
    let site = FileHTMLPreviewAddress(document: #"C:\site\a b\index.html"#, rootPath: #"C:\work"#)
    let style = try #require(URL(string: "style.css", relativeTo: site.pageURL)?.absoluteURL)
    let path = try #require(FileHTMLPreviewAddress.path(of: style))

    #expect(site.isPage(site.pageURL))
    #expect(path == "C:/site/a b/style.css")
    #expect(site.files(for: path) == [path])
    #expect(site.files(for: "C:/work/asset.png") == ["C:/work/asset.png"])
    #expect(site.files(for: "D:/work/asset.png").isEmpty)
    #expect(site.files(for: #"C:/work/..\private.txt"#).isEmpty)
    let escape = try #require(URL(string: "codevisor-file://preview/C:/work/..%5Cprivate.txt"))
    #expect(FileHTMLPreviewAddress.path(of: escape) == nil)
  }

  @Test("Paths round-trip through preview URLs, including spaces and home-relative paths")
  func roundTrip() {
    for path in ["/work/My Site/index.html", "~/Desktop/page.html", "/work/a#b?.html"] {
      #expect(FileHTMLPreviewAddress.path(of: FileHTMLPreviewAddress.url(for: path)) == path)
    }
  }
}
