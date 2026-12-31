// Paints a page that is described in JSON, with the text and symbol drawing of macOS. It knows nothing about icons.
import AppKit

struct Item: Decodable {
  let kind: String
  var x: Double = 0, y: Double = 0
  var w: Double?, h: Double?, r: Double?
  var d: String?, k: Double?
  var fill: String?, line: String?
  var text: String?, name: String?
  var size: Double?, weight: String?, scale: String?, align: String?, mono: Bool?
  var zoom: Int?
  var items: [Item]?
  enum CodingKeys: String, CodingKey {
    case kind, x, y, w, h, r, d, k, fill, line, text, name, size, weight, scale, align, mono, zoom, items
  }
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    kind = try c.decode(String.self, forKey: .kind)
    x = try c.decodeIfPresent(Double.self, forKey: .x) ?? 0
    y = try c.decodeIfPresent(Double.self, forKey: .y) ?? 0
    w = try c.decodeIfPresent(Double.self, forKey: .w)
    h = try c.decodeIfPresent(Double.self, forKey: .h)
    r = try c.decodeIfPresent(Double.self, forKey: .r)
    d = try c.decodeIfPresent(String.self, forKey: .d)
    k = try c.decodeIfPresent(Double.self, forKey: .k)
    fill = try c.decodeIfPresent(String.self, forKey: .fill)
    line = try c.decodeIfPresent(String.self, forKey: .line)
    text = try c.decodeIfPresent(String.self, forKey: .text)
    name = try c.decodeIfPresent(String.self, forKey: .name)
    size = try c.decodeIfPresent(Double.self, forKey: .size)
    weight = try c.decodeIfPresent(String.self, forKey: .weight)
    scale = try c.decodeIfPresent(String.self, forKey: .scale)
    align = try c.decodeIfPresent(String.self, forKey: .align)
    mono = try c.decodeIfPresent(Bool.self, forKey: .mono)
    zoom = try c.decodeIfPresent(Int.self, forKey: .zoom)
    items = try c.decodeIfPresent([Item].self, forKey: .items)
  }
}

struct Page: Decodable {
  let width: Double, height: Double, scale: Double
  let items: [Item]
}

/// "RRGGBB" or "RRGGBBAA".
func color(_ hex: String?) -> NSColor {
  guard let hex, let value = UInt64(hex.count == 6 ? hex + "ff" : hex, radix: 16) else { return .magenta }
  let part = { (shift: UInt64) in Double((value >> shift) & 255) / 255 }
  return NSColor(srgbRed: part(24), green: part(16), blue: part(8), alpha: part(0))
}

func weight(_ name: String?) -> NSFont.Weight {
  let known: [String: NSFont.Weight] = [
    "ultralight": .ultraLight, "light": .light, "regular": .regular, "medium": .medium, "semibold": .semibold, "bold": .bold, "black": .black
  ]
  return known[name ?? "regular"] ?? .regular
}

func path(_ d: String) -> CGPath {
  let out = CGMutablePath()
  var words = d.split(separator: " ")[...]
  func point() -> CGPoint { CGPoint(x: Double(words.removeFirst())!, y: Double(words.removeFirst())!) }
  while let letter = words.popFirst() {
    switch letter {
    case "M": out.move(to: point())
    case "L": out.addLine(to: point())
    case "C":
      let (a, b) = (point(), point())
      out.addCurve(to: point(), control1: a, control2: b)
    default: out.closeSubpath()
    }
  }
  return out
}

func canvas(_ width: Double, _ height: Double, _ scale: Double) -> CGContext {
  let c = CGContext(
    data: nil, width: Int((width * scale).rounded()), height: Int((height * scale).rounded()), bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  c.translateBy(x: 0, y: height * scale)
  c.scaleBy(x: scale, y: -scale)
  c.setAllowsFontSmoothing(false)
  return c
}

func paintText(_ item: Item) {
  let size = item.size ?? 13
  let font = item.mono == true
    ? NSFont.monospacedSystemFont(ofSize: size, weight: weight(item.weight)) : NSFont.systemFont(ofSize: size, weight: weight(item.weight))
  let text = NSAttributedString(string: item.text ?? "", attributes: [.font: font, .foregroundColor: color(item.fill)])
  let shares: [String: CGFloat] = ["center": 0.5, "right": 1]
  let share = shares[item.align ?? "left"] ?? 0
  text.draw(at: NSPoint(x: item.x - text.size().width * share, y: item.y - font.ascender))
}

/// The middle of its alignment box goes to the place, as it does beside text.
func paintSymbol(_ item: Item, _ context: CGContext) {
  let scales: [String: NSImage.SymbolScale] = ["small": .small, "medium": .medium, "large": .large]
  let look = NSImage.SymbolConfiguration(pointSize: item.size ?? 13, weight: weight(item.weight), scale: scales[item.scale ?? "medium"]!)
    .applying(.preferringMonochrome())
  guard let image = NSImage(systemSymbolName: item.name ?? "", accessibilityDescription: nil)?.withSymbolConfiguration(look) else {
    return print("no symbol", item.name ?? "")
  }
  let box = image.alignmentRect
  var origin = NSPoint(x: item.x - box.midX, y: item.y - (image.size.height - box.midY))
  // On a normal screen, layout puts a symbol on whole pixels.
  if context.ctm.a == 1 { origin = NSPoint(x: origin.x.rounded(), y: origin.y.rounded()) }
  let frame = NSRect(origin: origin, size: image.size)
  context.beginTransparencyLayer(auxiliaryInfo: nil)
  image.draw(in: frame, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
  context.setBlendMode(.sourceIn)
  context.setFillColor(color(item.fill).cgColor)
  context.fill(frame.insetBy(dx: -4, dy: -4))
  context.endTransparencyLayer()
}

/// Regions with their own scale come from a picture that another run of this program made: AppKit keeps symbols it has
/// drawn once, and would draw those of a normal screen from the ones for Retina.
func paintPixels(_ item: Item, _ context: CGContext) {
  let zoom = Double(item.zoom ?? 1)
  guard let file = item.name, let data = try? Data(contentsOf: URL(fileURLWithPath: file)),
    let small = NSBitmapImageRep(data: data)?.cgImage
  else { return print("no picture", item.name ?? "") }
  context.saveGState()
  context.interpolationQuality = .none
  context.translateBy(x: item.x, y: item.y + item.h! * zoom)
  context.scaleBy(x: 1, y: -1)
  context.draw(small, in: CGRect(x: 0, y: 0, width: item.w! * zoom, height: item.h! * zoom))
  context.restoreGState()
}

func paint(_ items: [Item], _ context: CGContext) {
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
  for item in items {
    switch item.kind {
    case "rect":
      let box = CGRect(x: item.x, y: item.y, width: item.w!, height: item.h!)
      let shape = NSBezierPath(roundedRect: box, xRadius: item.r ?? 0, yRadius: item.r ?? 0)
      if item.fill != nil { color(item.fill).setFill(); shape.fill() }
      if item.line != nil { color(item.line).setStroke(); shape.lineWidth = item.k ?? 1; shape.stroke() }
    case "path":
      context.saveGState()
      context.translateBy(x: item.x, y: item.y)
      context.scaleBy(x: item.k ?? 1, y: item.k ?? 1)
      context.addPath(path(item.d!))
      context.setFillColor(color(item.fill).cgColor)
      context.fillPath(using: .winding)
      context.restoreGState()
    case "text": paintText(item)
    case "symbol": paintSymbol(item, context)
    case "pixels": paintPixels(item, context)
    default: print("unknown", item.kind)
    }
  }
  NSGraphicsContext.restoreGraphicsState()
}

let page = try JSONDecoder().decode(Page.self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
let context = canvas(page.width, page.height, page.scale)
paint(page.items, context)
let image = NSBitmapImageRep(cgImage: context.makeImage()!)
try image.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[2]))
