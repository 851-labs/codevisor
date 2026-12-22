import CoreGraphics
import Foundation

struct ImageMarkupStroke: Sendable {
  enum Tool: String, CaseIterable, Sendable {
    case pen = "Draw"
    case arrow = "Arrow"
    case rectangle = "Rectangle"
    case ellipse = "Oval"

    var symbol: String {
      switch self {
      case .pen: "pencil"
      case .arrow: "arrow.up.right"
      case .rectangle: "rectangle"
      case .ellipse: "oval"
      }
    }
  }

  enum Ink: String, CaseIterable, Sendable {
    case red, yellow, green, blue, white, black

    var color: CGColor {
      switch self {
      case .red: CGColor(srgbRed: 1, green: 0.18, blue: 0.21, alpha: 1)
      case .yellow: CGColor(srgbRed: 1, green: 0.8, blue: 0, alpha: 1)
      case .green: CGColor(srgbRed: 0.15, green: 0.81, blue: 0.35, alpha: 1)
      case .blue: CGColor(srgbRed: 0, green: 0.48, blue: 1, alpha: 1)
      case .white: CGColor(gray: 1, alpha: 1)
      case .black: CGColor(gray: 0, alpha: 1)
      }
    }
  }

  let tool: Tool
  let ink: Ink
  let width: CGFloat
  let start: CGPoint
  private(set) var end: CGPoint
  private var points: [CGPoint]

  init(tool: Tool, ink: Ink, width: CGFloat, start: CGPoint) {
    self.tool = tool
    self.ink = ink
    self.width = width
    self.start = start
    end = start
    points = [start]
  }

  mutating func extend(to point: CGPoint) {
    guard point != end else { return }
    end = point
    if tool == .pen { points.append(point) }
  }

  var isVisible: Bool {
    switch tool {
    case .pen: true
    case .arrow: end != start
    case .rectangle, .ellipse: !bounds.isEmpty
    }
  }

  func draw(in context: CGContext) {
    guard isVisible else { return }
    context.setStrokeColor(ink.color)
    context.setLineCap(.round)
    context.setLineJoin(.round)
    context.setLineWidth(width)

    switch tool {
    case .pen: drawPen(in: context)
    case .arrow: drawArrow(in: context)
    case .rectangle: context.stroke(bounds)
    case .ellipse: context.strokeEllipse(in: bounds)
    }
  }

  private var bounds: CGRect {
    CGRect(x: start.x, y: start.y, width: end.x - start.x, height: end.y - start.y).standardized
  }

  private func drawPen(in context: CGContext) {
    if points.count == 1 {
      context.setFillColor(ink.color)
      context.fillEllipse(in: CGRect(origin: start, size: .zero).insetBy(dx: -width / 2, dy: -width / 2))
      return
    }
    context.addLines(between: points)
    context.strokePath()
  }

  private func drawArrow(in context: CGContext) {
    let dx = end.x - start.x
    let dy = end.y - start.y
    let angle = atan2(dy, dx)
    let length = min(width * 5, hypot(dx, dy) * 0.5)
    let spread = CGFloat.pi / 6

    context.move(to: start)
    context.addLine(to: end)
    for direction in [angle - spread, angle + spread] {
      context.move(to: end)
      context.addLine(to: CGPoint(x: end.x - length * cos(direction), y: end.y - length * sin(direction)))
    }
    context.strokePath()
  }
}
