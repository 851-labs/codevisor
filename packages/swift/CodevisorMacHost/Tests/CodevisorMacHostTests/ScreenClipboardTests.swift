import AppKit
import Testing

@testable import CodevisorMacHost

@MainActor
struct ScreenClipboardTests {
  private let source = NSPasteboard.withUniqueName()
  private let target = NSPasteboard.withUniqueName()

  @Test func carriesEveryFormOfACopyToAnotherPasteboard() throws {
    let item = NSPasteboardItem()
    item.setString("bold", forType: .string)
    item.setString("<b>bold</b>", forType: .html)
    item.setData(Data([1, 2, 3]), forType: .png)
    source.clearContents()
    source.writeObjects([item])
    var from = ScreenClipboard(pasteboard: .init(source))

    let size = from.read(automatic: true, into: nil, 0)
    var bytes = [UInt8](repeating: 0, count: Int(size))
    #expect(from.read(automatic: true, into: &bytes, size) == size)

    #expect(ScreenClipboard(pasteboard: .init(target)).write(Data(bytes)))
    #expect(target.string(forType: .string) == "bold")
    #expect(target.string(forType: .html) == "<b>bold</b>")
    #expect(target.data(forType: .png) == Data([1, 2, 3]))
  }

  @Test func keepsWhatIsMarkedAsPrivateUntilSomebodyAsksForIt() {
    let item = NSPasteboardItem()
    item.setString("secret", forType: .string)
    item.setString("", forType: .init("org.nspasteboard.ConcealedType"))
    source.clearContents()
    source.writeObjects([item])
    let clipboard = ScreenClipboard(pasteboard: .init(source))

    #expect(clipboard.contents(automatic: true) == nil)
    #expect(clipboard.contents(automatic: false) != nil)
  }

  @Test func leavesThePasteboardAloneWhenTheBytesAreBroken() {
    target.clearContents()
    target.setString("mine", forType: .string)

    #expect(!ScreenClipboard(pasteboard: .init(target)).write(Data([0, 0, 0, 1])))
    #expect(target.string(forType: .string) == "mine")
  }
}
