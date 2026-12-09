import Testing
@testable import CodevisorUI

@Suite("New Chat promotion state")
struct NewChatPromotionStateTests {
  @Test("The sheet stays live until both animations land and the route is ready")
  func commitWaitsForEveryOwner() {
    for workspace in [false, true] {
      for surface in [false, true] {
        for send in [false, true] {
          var state = animating(workspace: workspace, surface: surface, send: send)
          let everyOwnerReported = workspace && surface && send
          #expect(state.canCommit == everyOwnerReported)

          let committed = state.beginCommitting()

          #expect(committed == everyOwnerReported)
          #expect(state.phase == (everyOwnerReported ? .committing : .animating))
        }
      }
    }
  }

  @Test("A commit cannot run twice")
  func commitRunsOnce() {
    var state = animating(workspace: true, surface: true, send: true)
    let first = state.beginCommitting()
    let second = state.beginCommitting()
    state.settle()
    let afterSettling = state.beginCommitting()

    #expect([first, second, afterSettling] == [true, false, false])
    #expect(state.phase == .settled)
  }

  @Test("Nothing commits while the sheet is still composing")
  func composingCannotCommit() {
    var state = NewChatPromotionState()
    state.markWorkspaceReady()
    state.markSurfaceExpanded()
    state.startSendAnimation()
    state.finishSendAnimation()

    let committed = state.beginCommitting()

    #expect(!committed)
    #expect(state.phase == .composing)
  }

  @Test("Only a composing sheet starts animating")
  func animatingStartsFromComposing() {
    var state = NewChatPromotionState()
    let first = state.beginAnimating()
    let second = state.beginAnimating()
    state.settle()
    let afterSettling = state.beginAnimating()

    #expect([first, second, afterSettling] == [true, false, false])
    #expect(state.phase == .settled)
  }

  @Test("A handoff that gives up settles from any phase, once")
  func settlingIsTerminal() {
    var composing = NewChatPromotionState()
    var animating = animating(workspace: false, surface: false, send: false)

    let settled = [composing.settle(), animating.settle()]
    let settledAgain = [composing.settle(), animating.settle()]

    #expect(settled == [true, true])
    #expect(settledAgain == [false, false])
  }

  @Test("The first send animation is counted once, in order")
  func firstSendIsCountedOnce() {
    var state = NewChatPromotionState()
    let started = [state.startSendAnimation(), state.startSendAnimation()]
    let finished = [state.finishSendAnimation(), state.finishSendAnimation()]
    let restarted = state.startSendAnimation()

    #expect(started == [true, false])
    #expect(finished == [true, false])
    #expect(!restarted)
    #expect(state.sendAnimation == .finished)
  }

  @Test("The route is pushed once and the promotion chrome is shown once")
  func latchesFireOnce() {
    var state = NewChatPromotionState()
    let pushed = [state.pushRoute(), state.pushRoute()]
    let shown = [state.showPromotionChrome(), state.showPromotionChrome()]

    #expect(pushed == [true, false])
    #expect(shown == [true, false])
  }

  private func animating(workspace: Bool, surface: Bool, send: Bool) -> NewChatPromotionState {
    var state = NewChatPromotionState()
    state.beginAnimating()
    if workspace { state.markWorkspaceReady() }
    if surface { state.markSurfaceExpanded() }
    if send {
      state.startSendAnimation()
      state.finishSendAnimation()
    }
    return state
  }
}
