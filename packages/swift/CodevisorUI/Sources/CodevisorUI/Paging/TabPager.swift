import SwiftUI

@MainActor
@Observable
public final class TabPager<Tab: Hashable & Sendable> {
  public let tabs: [Tab]
  public private(set) var selection: Tab
  private(set) var progress: CGFloat = 0
  private(set) var jump: PageJump?
  private(set) var fade: CGFloat = 0
  private(set) var visible: Set<Tab>
  private(set) var loaded: Set<Tab>
  private(set) var request: PageRequest<Tab>?
  @ObservationIgnored var reducesMotion = false
  @ObservationIgnored private var phase = ScrollPhase.idle
  @ObservationIgnored private var awaitsSlot = false

  public init(tabs: [Tab], selection: Tab) {
    self.tabs = tabs
    self.selection = selection
    visible = [selection]
    loaded = [selection]
  }

  var motion: PageMotion { PageMotion(jump: jump, fade: fade) }

  public func select(_ tab: Tab) {
    guard tab != selection, let page = tabs.firstIndex(of: tab) else { return }

    let start = shownPage
    selection = tab
    if start == page {
      endJump()
      scroll(to: page, isAnimated: false)
    } else if jump == nil, !reducesMotion, abs(CGFloat(page) - progress) <= 1 {
      scroll(to: page, isAnimated: true)
    } else {
      begin(PageJump(start: start, end: page, fades: reducesMotion))
    }
    updateVisible()
  }

  func moved(to progress: CGFloat) {
    guard progress != self.progress else { return }

    self.progress = progress
    if phase == .decelerating { selection = tabs[shownPage] }
    updateVisible()
    if awaitsSlot { departFromSlot() }
  }

  func enter(_ phase: ScrollPhase) {
    self.phase = phase
    guard phase == .idle, !awaitsSlot, jump?.fades != true else { return }

    if let jump, shownPage != jump.end { scroll(to: jump.end, isAnimated: false) }
    settle()
  }

  func settle() {
    let page = jump?.end ?? shownPage
    endJump()
    selection = tabs[page]
    updateVisible()
    load([page - 1, page + 1].filter(tabs.indices.contains).map { tabs[$0] })
  }

  private var shownPage: Int {
    if let jump {
      let fraction = jump.fades ? fade : jump.fraction(at: progress)
      return fraction < 0.5 ? jump.start : jump.end
    }
    return min(max(Int(progress.rounded()), 0), tabs.count - 1)
  }

  private func begin(_ jump: PageJump) {
    self.jump = jump
    fade = 0
    awaitsSlot = true
    scroll(to: jump.slot, isAnimated: false)
    departFromSlot()
  }

  private func departFromSlot() {
    guard let jump, abs(progress - CGFloat(jump.slot)) < 0.01 else { return }

    awaitsSlot = false
    guard jump.fades else { return scroll(to: jump.end, isAnimated: true) }
    let number = request?.number
    withAnimation(Motion.page()) {
      fade = 1
    } completion: { [weak self] in
      if self?.request?.number == number { self?.settle() }
    }
  }

  private func endJump() {
    jump = nil
    fade = 0
    awaitsSlot = false
  }

  private func scroll(to page: Int, isAnimated: Bool) {
    request = PageRequest(tab: tabs[page], isAnimated: isAnimated, number: (request?.number ?? 0) + 1)
  }

  private func updateVisible() {
    let motion = motion
    let shown = Set(tabs.indices.filter { motion.isVisible($0, at: progress) }.map { tabs[$0] })
    guard shown != visible else { return }

    visible = shown
    load(shown)
  }

  private func load(_ more: some Sequence<Tab>) {
    let all = loaded.union(more)
    if all != loaded { loaded = all }
  }
}
