#define BLOOD_TERMINAL_INTERNAL
#import "terminal_surface.h"
#import <QuartzCore/QuartzCore.h>
#include <math.h>

@interface BloodTerminalCanvas : NSView
@end

@implementation BloodTerminalCanvas
- (NSView *)hitTest:(NSPoint)point {
    (void)point;
    return nil;
}
@end

static ghostty_input_mouse_momentum_e momentum(NSEventPhase phase) {
    switch (phase) {
        case NSEventPhaseBegan: return GHOSTTY_MOUSE_MOMENTUM_BEGAN;
        case NSEventPhaseStationary: return GHOSTTY_MOUSE_MOMENTUM_STATIONARY;
        case NSEventPhaseChanged: return GHOSTTY_MOUSE_MOMENTUM_CHANGED;
        case NSEventPhaseEnded: return GHOSTTY_MOUSE_MOMENTUM_ENDED;
        case NSEventPhaseCancelled: return GHOSTTY_MOUSE_MOMENTUM_CANCELLED;
        case NSEventPhaseMayBegin: return GHOSTTY_MOUSE_MOMENTUM_MAY_BEGIN;
        default: return GHOSTTY_MOUSE_MOMENTUM_NONE;
    }
}

static BOOL validDimension(CGFloat size) {
    return isfinite(size) && size >= 1 && size <= UINT32_MAX;
}

typedef NS_ENUM(NSUInteger, BloodTerminalVisibility) {
    VisibilityUnknown,
    VisibilityHidden,
    VisibilityInactive,
    VisibilityFocused
};

extern BOOL CodevisorPostPaneShortcut(uint64_t host, NSEvent *event);

@implementation BloodTerminalSurface {
    BloodGhostty *_terminal;
    BloodTerminalKeyboard *_keyboard;
    NSTrackingArea *_tracking;
    __weak NSWindow *_observedWindow;
    NSSize _pixels;
    CGFloat _scale;
    CGDirectDisplayID _display;
    BloodTerminalVisibility _visibility;
    NSUInteger _pressedButtons;
    BOOL _commandClick;
    BOOL _closed;
    NSTimeInterval _lastInput;
}

+ (BOOL)prepare {
    return [BloodGhostty prepare];
}

- (BOOL)attachDark:(BOOL)dark {
    if (!NSThread.isMainThread || _closed || !self.window) return NO;
    if (_terminal) {
        [_terminal setDark:dark];
        [self layoutTerminal];
        return YES;
    }

    NSView *canvas = [[BloodTerminalCanvas alloc] initWithFrame:self.bounds];
    [self addSubview:canvas];
    _terminal = [[BloodGhostty alloc] initWithCanvas:canvas dark:dark];
    if (!_terminal) {
        [canvas removeFromSuperview];
        return NO;
    }
    _keyboard = [[BloodTerminalKeyboard alloc] initWithView:self terminal:_terminal];
    [self observeWindow:self.window];
    [self updateTrackingAreas];
    [self.window invalidateCursorRectsForView:self];
    [self layoutTerminal];
    return YES;
}

- (void)layoutTerminal {
    if (!NSThread.isMainThread || _closed || !_terminal.surface) return;
    NSWindow *window = self.window;
    if (window) {
        NSView *canvas = _terminal.canvas;
        if (!NSEqualRects(canvas.frame, self.bounds)) canvas.frame = self.bounds;
        [self updateDisplay:[window.screen.deviceDescription[@"NSScreenNumber"] unsignedIntValue]];
        [self updateSize:[canvas convertSizeToBacking:canvas.bounds.size] scale:window.backingScaleFactor];
    }
    [self updateVisibilityForResponder:window.firstResponder == self];
}

- (void)receiveBytes:(NSData *)data replay:(BOOL)replay {
    [_terminal receiveBytes:data replay:replay || self.passive || self.hiddenOrHasHiddenAncestor];
}

- (BOOL)hasLinkFocus {
    return _visibility == VisibilityFocused && NSApp.isActive && self.acceptsFirstResponder &&
        self.window.isKeyWindow && self.window.firstResponder == self;
}

- (BOOL)capturesMouse { return _terminal.surface && ghostty_surface_mouse_captured(_terminal.surface); }

- (BOOL)takeClear { return self.hasLinkFocus && [_terminal takeClear]; }

- (NSData *)takeLink {
    NSData *link = [_terminal takeLink];
    return self.hasLinkFocus ? link : nil;
}

- (NSData *)takeInput:(NSUInteger)limit {
    if (!self.acceptsFirstResponder) return [NSData data];
    return [_terminal takeInput:limit] ?: [NSData data];
}

- (void)finishInput {
    [_terminal finishInput];
}

- (BOOL)overflow {
    return _terminal.overflow;
}

- (uint16_t)columns {
    if (!_terminal.surface || !_pixels.width) return 0;
    return ghostty_surface_size(_terminal.surface).columns;
}

- (uint16_t)rows {
    if (!_terminal.surface || !_pixels.height) return 0;
    return ghostty_surface_size(_terminal.surface).rows;
}

- (void)closeTerminal {
    if (!NSThread.isMainThread) {
        dispatch_async(dispatch_get_main_queue(), ^{ [self closeTerminal]; });
        return;
    }
    if (_closed) return;
    _closed = YES;
    [self observeWindow:nil];
    [self updateVisibilityForResponder:NO];
    if (self.window.firstResponder == self) [self.window makeFirstResponder:nil];
    [self resetInteraction];
    _keyboard = nil;
    [self stopTracking];
    [_terminal.canvas removeFromSuperview];
    [_terminal close];
    _terminal = nil;
    [self.window invalidateCursorRectsForView:self];
}

- (void)dealloc {
    [_terminal close];
}

- (void)updateDisplay:(CGDirectDisplayID)display {
    if (!display || display == _display) return;
    _display = display;
    ghostty_surface_set_display_id(_terminal.surface, display);
}

- (void)updateSize:(NSSize)size scale:(CGFloat)scale {
    if (!validDimension(scale) || !validDimension(size.width) || !validDimension(size.height)) {
        _pixels = NSZeroSize;
        return;
    }
    NSSize pixels = NSMakeSize(floor(size.width), floor(size.height));
    if (_scale == scale && NSEqualSizes(pixels, _pixels)) return;
    if (_scale != scale) {
        _scale = scale;
        [CATransaction begin];
        [CATransaction setDisableActions:YES];
        _terminal.canvas.layer.contentsScale = scale;
        [CATransaction commit];
        ghostty_surface_set_content_scale(_terminal.surface, scale, scale);
    }
    _pixels = pixels;
    ghostty_surface_set_size(_terminal.surface, (uint32_t)pixels.width, (uint32_t)pixels.height);
    ghostty_surface_refresh(_terminal.surface);
    if (self.hasMarkedText) [self.inputContext invalidateCharacterCoordinates];
}

- (void)observeWindow:(NSWindow *)window {
    if (window == _observedWindow) return;
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    NSArray *focus = @[NSApplicationDidBecomeActiveNotification, NSApplicationDidResignActiveNotification];
    for (NSNotificationName name in focus) {
        if (_observedWindow) [center removeObserver:self name:name object:NSApp];
        if (window) [center addObserver:self selector:@selector(windowChanged:) name:name object:NSApp];
    }
    NSArray *names = @[NSWindowDidChangeScreenNotification, NSWindowDidChangeOcclusionStateNotification,
        NSWindowDidBecomeKeyNotification, NSWindowDidResignKeyNotification, NSWindowWillCloseNotification];
    for (NSNotificationName name in names) {
        if (_observedWindow) [center removeObserver:self name:name object:_observedWindow];
        if (window) [center addObserver:self selector:@selector(windowChanged:) name:name object:window];
    }
    _observedWindow = window;
}

- (void)windowChanged:(NSNotification *)note {
    if ([note.name isEqual:NSWindowWillCloseNotification]) [self closeTerminal];
    else [self layoutTerminal];
}

- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    if (!_terminal.surface) return;
    [self observeWindow:self.window];
    [self layoutTerminal];
}

- (void)viewDidChangeBackingProperties {
    [super viewDidChangeBackingProperties];
    [self layoutTerminal];
}

- (void)layout {
    [super layout];
    [self layoutTerminal];
}

- (void)setHidden:(BOOL)hidden {
    if (self.hidden == hidden) return;
    if (hidden) {
        [super setHidden:YES];
        [self resetInteraction];
        [self stopTracking];
        _lastInput = 0;
        [_terminal takeInput:NSUIntegerMax];
    } else {
        [_terminal takeInput:NSUIntegerMax];
        [super setHidden:NO];
        [self updateTrackingAreas];
    }
    [self.window invalidateCursorRectsForView:self];
}

- (void)resetInteraction {
    [_terminal cancelClear];
    [_terminal takeLink];
    [self releaseButtons];
    [_keyboard reset];
    if (_terminal.surface) ghostty_surface_mouse_pos(_terminal.surface, -1, -1, GHOSTTY_MODS_NONE);
}

- (void)viewDidHide {
    [super viewDidHide];
    [self updateVisibilityForResponder:NO];
}

- (void)viewDidUnhide {
    [super viewDidUnhide];
    [self layoutTerminal];
}

- (void)updateVisibilityForResponder:(BOOL)responder {
    if (!_terminal.surface) return;
    NSWindow *window = self.window;
    BOOL visible = !_closed && (window.occlusionState & NSWindowOcclusionStateVisible) &&
        !self.hiddenOrHasHiddenAncestor && !NSIsEmptyRect(self.visibleRect) && _pixels.width > 0;
    BOOL focused = visible && NSApp.isActive && window.isKeyWindow && !self.passive && responder;
    BloodTerminalVisibility next = visible ? VisibilityInactive : VisibilityHidden;
    if (focused) next = VisibilityFocused;
    if (next == _visibility) return;
    BOOL lostFocus = _visibility == VisibilityFocused && !focused;
    _visibility = next;
    if (lostFocus || !visible) [self resetInteraction];
    ghostty_surface_set_occlusion(_terminal.surface, visible);
    ghostty_surface_set_focus(_terminal.surface, focused);
}

- (BOOL)acceptsFirstResponder {
    return !self.passive && !_closed && _terminal.surface && self.window && !self.hiddenOrHasHiddenAncestor;
}

- (NSView *)hitTest:(NSPoint)point {
    if (!self.acceptsFirstResponder) return nil;
    return [super hitTest:point];
}

- (BOOL)acceptsFirstMouse:(NSEvent *)event {
    (void)event;
    return self.acceptsFirstResponder;
}

- (BOOL)becomeFirstResponder {
    if (!self.acceptsFirstResponder || ![super becomeFirstResponder]) return NO;
    [self updateVisibilityForResponder:YES];
    return YES;
}

- (BOOL)resignFirstResponder {
    if (![super resignFirstResponder]) return NO;
    [self updateVisibilityForResponder:NO];
    return YES;
}

- (void)updateTrackingAreas {
    [super updateTrackingAreas];
    if (_tracking || !self.acceptsFirstResponder) return;
    NSTrackingAreaOptions options = NSTrackingMouseEnteredAndExited | NSTrackingMouseMoved |
        NSTrackingInVisibleRect | NSTrackingActiveAlways;
    _tracking = [[NSTrackingArea alloc] initWithRect:NSZeroRect options:options owner:self userInfo:nil];
    [self addTrackingArea:_tracking];
}

- (void)stopTracking {
    if (!_tracking) return;
    [self removeTrackingArea:_tracking];
    _tracking = nil;
}

- (void)resetCursorRects {
    [super resetCursorRects];
    if (self.acceptsFirstResponder) [self addCursorRect:self.visibleRect cursor:_terminal.cursor];
}

- (void)mouseMoved:(NSEvent *)event {
    if (!self.acceptsFirstResponder) return;
    NSPoint point = [_terminal.canvas convertPoint:event.locationInWindow fromView:nil];
    CGFloat y = NSMaxY(_terminal.canvas.bounds) - point.y;
    ghostty_surface_mouse_pos(_terminal.surface, point.x, y, BloodTerminalModifiers(event.modifierFlags));
}

- (void)mouseEntered:(NSEvent *)event {
    if (!self.acceptsFirstResponder) return;
    _lastInput = NSProcessInfo.processInfo.systemUptime;
    [self mouseMoved:event];
}

- (void)mouseExited:(NSEvent *)event {
    if (!self.acceptsFirstResponder || _pressedButtons) return;
    ghostty_surface_mouse_pos(_terminal.surface, -1, -1, BloodTerminalModifiers(event.modifierFlags));
}

- (BOOL)containsMouse:(NSEvent *)event {
    return NSPointInRect([self convertPoint:event.locationInWindow fromView:nil], self.visibleRect);
}

- (BOOL)isCommandClick:(NSEvent *)event {
    if (event != NSApp.currentEvent || event.window != self.window || !self.hasLinkFocus) return NO;
    NSEventModifierFlags flags = NSEventModifierFlagCommand | NSEventModifierFlagOption | NSEventModifierFlagControl | NSEventModifierFlagShift;
    if ((event.modifierFlags & flags) != NSEventModifierFlagCommand) return NO;
    return [self containsMouse:event];
}

- (void)button:(NSEvent *)event state:(ghostty_input_mouse_state_e)state {
    if (!self.acceptsFirstResponder) return;
    NSInteger index = event.buttonNumber;
    if (index < 0 || index >= GHOSTTY_MOUSE_ELEVEN) return;
    NSUInteger bit = 1UL << index;
    BOOL confirm = NO;
    if (state == GHOSTTY_MOUSE_PRESS) {
        if (!index) _commandClick = event.type == NSEventTypeLeftMouseDown && [self isCommandClick:event];
        [self.window makeFirstResponder:self];
        if (!self.acceptsFirstResponder) return;
        _pressedButtons |= bit;
    } else {
        if (!(_pressedButtons & bit)) return;
        _pressedButtons &= ~bit;
        if (!index) {
            confirm = _commandClick && event.type == NSEventTypeLeftMouseUp && [self isCommandClick:event];
            _commandClick = NO;
        }
    }
    _lastInput = NSProcessInfo.processInfo.systemUptime;
    [self mouseMoved:event];
    ghostty_input_mouse_button_e button = (ghostty_input_mouse_button_e)(index + 1);
    ghostty_input_mods_e mods = BloodTerminalModifiers(event.modifierFlags);
    if (confirm && self.hasLinkFocus) [_terminal releaseCommandClick:mods];
    else ghostty_surface_mouse_button(_terminal.surface, state, button, mods);
    if (!_pressedButtons && ![self containsMouse:event]) [self mouseExited:event];
}

- (void)mouseDown:(NSEvent *)event { [self button:event state:GHOSTTY_MOUSE_PRESS]; }
- (void)rightMouseDown:(NSEvent *)event { [self button:event state:GHOSTTY_MOUSE_PRESS]; }
- (void)otherMouseDown:(NSEvent *)event { [self button:event state:GHOSTTY_MOUSE_PRESS]; }
- (void)mouseUp:(NSEvent *)event { [self button:event state:GHOSTTY_MOUSE_RELEASE]; }
- (void)rightMouseUp:(NSEvent *)event { [self button:event state:GHOSTTY_MOUSE_RELEASE]; }
- (void)otherMouseUp:(NSEvent *)event { [self button:event state:GHOSTTY_MOUSE_RELEASE]; }
- (void)mouseDragged:(NSEvent *)event { _commandClick = NO; [self mouseMoved:event]; }
- (void)rightMouseDragged:(NSEvent *)event { [self mouseMoved:event]; }
- (void)otherMouseDragged:(NSEvent *)event { [self mouseMoved:event]; }

- (void)releaseButtons {
    _commandClick = NO;
    if (!_terminal.surface) return;
    for (int index = 0; index < GHOSTTY_MOUSE_ELEVEN; index++) {
        if (!(_pressedButtons & (1UL << index))) continue;
        ghostty_input_mouse_button_e button = (ghostty_input_mouse_button_e)(index + 1);
        ghostty_surface_mouse_button(_terminal.surface, GHOSTTY_MOUSE_RELEASE, button, GHOSTTY_MODS_NONE);
    }
    _pressedButtons = 0;
}

- (void)mouseCancelled:(NSEvent *)event {
    if (!self.acceptsFirstResponder) return;
    [self releaseButtons];
    [self mouseExited:event];
}

- (void)scrollWheel:(NSEvent *)event {
    if (!self.acceptsFirstResponder) return;
    _lastInput = NSProcessInfo.processInfo.systemUptime;
    [self mouseMoved:event];
    BOOL precise = event.hasPreciseScrollingDeltas;
    double multiplier = precise ? 2 : 1;
    int mods = ((int)momentum(event.momentumPhase) << 1) | (precise ? 1 : 0);
    ghostty_surface_mouse_scroll(_terminal.surface,
        event.scrollingDeltaX * multiplier, event.scrollingDeltaY * multiplier, mods);
}

- (BOOL)recentInput {
    return _lastInput > 0 && NSProcessInfo.processInfo.systemUptime - _lastInput < 0.5;
}

- (BOOL)ownsKeyEvent:(NSEvent *)event {
    NSWindow *window = self.window;
    return window.isKeyWindow && event.window == window && window.firstResponder == self;
}

- (BOOL)performKeyEquivalent:(NSEvent *)event {
    if (!self.acceptsFirstResponder || event.type != NSEventTypeKeyDown || ![self ownsKeyEvent:event]) return NO;
    if (_host && !_keyboard.hasMarkedText && ([_terminal clearShortcut:event] || CodevisorPostPaneShortcut(_host, event))) return YES;
    _lastInput = NSProcessInfo.processInfo.systemUptime;
    return [_keyboard performKeyEquivalent:event];
}

- (void)keyDown:(NSEvent *)event {
    if (!self.acceptsFirstResponder) return;
    if ([self ownsKeyEvent:event]) {
        if (_host && !_keyboard.hasMarkedText && ([_terminal clearShortcut:event] || CodevisorPostPaneShortcut(_host, event))) return;
        _lastInput = NSProcessInfo.processInfo.systemUptime;
        if ([_keyboard handleKeyDown:event]) return;
    }
    [super keyDown:event];
}

- (void)keyUp:(NSEvent *)event {
    if (!self.acceptsFirstResponder) return;
    if ([self ownsKeyEvent:event]) [_keyboard keyUp:event];
    else [super keyUp:event];
}

- (void)flagsChanged:(NSEvent *)event {
    if (!self.acceptsFirstResponder) return;
    if ([self ownsKeyEvent:event]) [_keyboard flagsChanged:event];
    [super flagsChanged:event];
}

- (void)insertText:(id)string {
    [self insertText:string replacementRange:NSMakeRange(NSNotFound, 0)];
}

- (void)insertText:(id)string replacementRange:(NSRange)range {
    if (!self.acceptsFirstResponder) return;
    _lastInput = NSProcessInfo.processInfo.systemUptime;
    [_keyboard insertText:string replacementRange:range];
}

- (void)doCommandBySelector:(SEL)selector {
    if (!self.acceptsFirstResponder) return;
    if (_keyboard.interpreting) [_keyboard doCommandBySelector:selector];
    else [super doCommandBySelector:selector];
}

- (BloodTerminalKeyboard *)inputKeyboard {
    return self.acceptsFirstResponder ? _keyboard : nil;
}

- (void)setMarkedText:(id)string selectedRange:(NSRange)selection replacementRange:(NSRange)replacement {
    [self.inputKeyboard setMarkedText:string selectedRange:selection replacementRange:replacement];
}

- (void)unmarkText { [self.inputKeyboard unmarkText]; }
- (BOOL)hasMarkedText { return self.inputKeyboard.hasMarkedText; }
- (NSRange)markedRange { return self.inputKeyboard ? _keyboard.markedRange : NSMakeRange(NSNotFound, 0); }
- (NSRange)selectedRange { return self.inputKeyboard ? _keyboard.selectedRange : NSMakeRange(NSNotFound, 0); }
- (NSArray<NSAttributedStringKey> *)validAttributesForMarkedText { return @[]; }

- (NSAttributedString *)attributedSubstringForProposedRange:(NSRange)range actualRange:(NSRangePointer)actual {
    if (actual) *actual = NSMakeRange(NSNotFound, 0);
    return [self.inputKeyboard attributedSubstringForProposedRange:range actualRange:actual];
}

- (NSRect)firstRectForCharacterRange:(NSRange)range actualRange:(NSRangePointer)actual {
    if (!self.inputKeyboard) {
        if (actual) *actual = NSMakeRange(NSNotFound, 0);
        return NSZeroRect;
    }
    return [_keyboard firstRectForCharacterRange:range actualRange:actual];
}

- (NSUInteger)characterIndexForPoint:(NSPoint)point {
    return self.inputKeyboard ? [_keyboard characterIndexForPoint:point] : NSNotFound;
}
@end
