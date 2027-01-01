import AppKit
import CoreGraphics
import Foundation
import QuartzCore

final class ComputerUseCursorPanel: NSPanel {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }

  override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
    frameRect
  }
}

func computerUsePointerPath(tip: CGPoint, size: CGSize) -> NSBezierPath {
  let artwork = computerUsePointerArtwork(size: size)
  var placement = CGAffineTransform(
    translationX: tip.x - artwork.tip.x,
    y: tip.y - artwork.tip.y
  )
  return NSBezierPath(cgPath: artwork.cgPath.copy(using: &placement) ?? artwork.cgPath)
}

func computerUseCursorPanelOrigin(for tip: CGPoint) -> CGPoint {
  CGPoint(
    x: tip.x - ComputerUseCursorMetrics.tipAnchor.x,
    y: tip.y - ComputerUseCursorMetrics.tipAnchor.y
  )
}

func computerUseTipPreservingRotation(
  tip: CGPoint,
  pivot: CGPoint,
  angle: CGFloat
) -> CGAffineTransform {
  var transform = CGAffineTransform.identity
  transform = transform.translatedBy(x: pivot.x, y: pivot.y)
  transform = transform.rotated(by: angle)
  transform = transform.translatedBy(x: -pivot.x, y: -pivot.y)
  let transformedTip = tip.applying(transform)
  transform.tx += tip.x - transformedTip.x
  transform.ty += tip.y - transformedTip.y
  return transform
}

final class ComputerUseCursorView: NSView {
  var rotation: CGFloat = 0
  var rotationAroundCenter = false
  var bodyOffset: CGVector = .zero
  var clickProgress: CGFloat = 0
  var tint: NSColor = .black {
    didSet { needsDisplay = true }
  }

  override var isOpaque: Bool { false }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    guard let context = NSGraphicsContext.current?.cgContext else { return }
    context.clear(bounds)
    context.setAllowsAntialiasing(true)
    context.setShouldAntialias(true)

    let fogCenter = CGPoint(
      x: bounds.midX + bodyOffset.dx * 0.15,
      y: bounds.midY + bodyOffset.dy * 0.15
    )
    let radius: CGFloat = 28 + clickProgress * 1.0
    let fog =
      tint.blended(withFraction: 0.55, of: NSColor(calibratedWhite: 0.42, alpha: 1))
      ?? tint
    let colors =
      [
        fog.withAlphaComponent(0.32 + clickProgress * 0.02).cgColor,
        fog.withAlphaComponent(0.20 + clickProgress * 0.015).cgColor,
        fog.withAlphaComponent(0.07).cgColor,
        NSColor.clear.cgColor,
      ] as CFArray
    if let gradient = CGGradient(
      colorsSpace: CGColorSpaceCreateDeviceRGB(),
      colors: colors,
      locations: [0, 0.50, 0.82, 1]
    ) {
      context.drawRadialGradient(
        gradient,
        startCenter: fogCenter,
        startRadius: 0,
        endCenter: fogCenter,
        endRadius: radius,
        options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
      )
    }

    drawPointer(context)
  }

  private func drawPointer(_ context: CGContext) {
    let pointerTip = CGPoint(
      x: ComputerUseCursorMetrics.tipAnchor.x + bodyOffset.dx,
      y: ComputerUseCursorMetrics.tipAnchor.y + bodyOffset.dy
    )
    let path = computerUsePointerPath(
      tip: pointerTip,
      size: ComputerUseCursorMetrics.pointerSize
    )
    let rotationPivot =
      rotationAroundCenter
      ? CGPoint(x: path.bounds.midX, y: path.bounds.midY)
      : pointerTip

    context.saveGState()
    context.concatenate(
      computerUseTipPreservingRotation(
        tip: pointerTip,
        pivot: rotationPivot,
        angle: rotation
      )
    )
    context.translateBy(
      x: pointerTip.x,
      y: pointerTip.y
    )
    context.scaleBy(
      x: 1 - clickProgress * 0.04,
      y: 1 + clickProgress * 0.02
    )
    context.translateBy(
      x: -pointerTip.x,
      y: -pointerTip.y
    )

    fillPointer(path)
    context.restoreGState()
  }

  private func fillPointer(_ path: NSBezierPath) {
    NSGraphicsContext.saveGraphicsState()
    let shadow = NSShadow()
    shadow.shadowBlurRadius = 3.2 + clickProgress * 1.4
    shadow.shadowOffset = CGSize(width: 0, height: -0.35)
    shadow.shadowColor = NSColor.black.withAlphaComponent(0.11)
    shadow.set()
    NSColor.black.withAlphaComponent(0.05).setFill()
    path.fill()
    NSGraphicsContext.restoreGraphicsState()

    tint.withAlphaComponent(0.94).setFill()
    path.fill()
    NSColor(calibratedWhite: 0.90, alpha: 0.92).setStroke()
    path.lineWidth = 1.25
    path.lineJoinStyle = .round
    path.lineCapStyle = .round
    path.stroke()
  }

}
