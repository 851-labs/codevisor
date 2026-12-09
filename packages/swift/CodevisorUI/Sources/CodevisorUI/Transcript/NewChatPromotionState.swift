public struct NewChatPromotionState: Equatable, Sendable {
  public enum Phase: Equatable, Sendable {
    case composing
    case animating
    case committing
    case settled
  }

  public enum SendAnimation: Equatable, Sendable {
    case pending
    case running
    case finished
  }

  public private(set) var phase = Phase.composing
  public private(set) var sendAnimation = SendAnimation.pending
  public private(set) var isWorkspaceReady = false
  public private(set) var isSurfaceExpanded = false
  public private(set) var hasPushedRoute = false
  public private(set) var showsPromotionChrome = false

  public init() {}

  public var canCommit: Bool {
    phase == .animating && isWorkspaceReady && isSurfaceExpanded && sendAnimation == .finished
  }

  @discardableResult
  public mutating func beginAnimating() -> Bool {
    guard phase == .composing else { return false }

    phase = .animating
    return true
  }

  @discardableResult
  public mutating func beginCommitting() -> Bool {
    guard canCommit else { return false }

    phase = .committing
    return true
  }

  @discardableResult
  public mutating func settle() -> Bool {
    guard phase != .settled else { return false }

    phase = .settled
    return true
  }

  @discardableResult
  public mutating func startSendAnimation() -> Bool {
    guard sendAnimation == .pending else { return false }

    sendAnimation = .running
    return true
  }

  @discardableResult
  public mutating func finishSendAnimation() -> Bool {
    guard sendAnimation != .finished else { return false }

    sendAnimation = .finished
    return true
  }

  @discardableResult
  public mutating func markWorkspaceReady() -> Bool {
    guard !isWorkspaceReady else { return false }

    isWorkspaceReady = true
    return true
  }

  @discardableResult
  public mutating func markSurfaceExpanded() -> Bool {
    guard !isSurfaceExpanded else { return false }

    isSurfaceExpanded = true
    return true
  }

  @discardableResult
  public mutating func pushRoute() -> Bool {
    guard !hasPushedRoute else { return false }

    hasPushedRoute = true
    return true
  }

  @discardableResult
  public mutating func showPromotionChrome() -> Bool {
    guard !showsPromotionChrome else { return false }

    showsPromotionChrome = true
    return true
  }
}
