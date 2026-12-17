#if os(iOS)
  import UIKit

  final class ScreenSharingCursorView: UIView {
    init() {
      super.init(frame: .zero)
      isUserInteractionEnabled = false
      let arrow = CAShapeLayer()
      let path = UIBezierPath()
      path.move(to: .zero)
      path.addLine(to: CGPoint(x: 2, y: 24))
      path.addLine(to: CGPoint(x: 8, y: 18))
      path.addLine(to: CGPoint(x: 13, y: 28))
      path.addLine(to: CGPoint(x: 18, y: 25))
      path.addLine(to: CGPoint(x: 13, y: 16))
      path.addLine(to: CGPoint(x: 22, y: 15))
      path.close()
      arrow.path = path.cgPath
      arrow.fillColor = UIColor.black.cgColor
      arrow.strokeColor = UIColor.white.cgColor
      arrow.lineWidth = 2
      arrow.lineJoin = .round
      arrow.shadowColor = UIColor.black.cgColor
      arrow.shadowOffset = CGSize(width: 0, height: 1)
      arrow.shadowOpacity = 0.55
      arrow.shadowRadius = 2
      layer.addSublayer(arrow)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func show(at tip: CGPoint, in viewport: CGRect) {
      center = tip
      transform = CGAffineTransform(
        scaleX: tip.x > viewport.maxX - 24 ? -1 : 1,
        y: tip.y > viewport.maxY - 30 ? -1 : 1)
    }
  }
#endif
