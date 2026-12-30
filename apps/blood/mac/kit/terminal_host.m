#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#import "terminal_surface.h"
#include <math.h>

extern void *blood_mac_nswindow(uint64_t host);
static char consoleKey;

@interface BloodConsolePane : NSObject
@property(nonatomic) uint64_t host;
@property(nonatomic) uint64_t visit;
@property(nonatomic) BloodTerminalSurface *surface;
@property(nonatomic, weak) NSResponder *previous;
@property(nonatomic) BOOL dark;
@property(nonatomic) BOOL restoreFocus;
- (BOOL)mount:(NSWindow *)window rect:(NSRect)rect;
- (BOOL)reset;
- (void)stop;
@end

@implementation BloodConsolePane

- (BOOL)mount:(NSWindow *)window rect:(NSRect)rect {
    if (![BloodTerminalSurface prepare]) return NO;
    _previous = window.firstResponder;
    _surface = [[BloodTerminalSurface alloc] initWithFrame:rect];
    _surface.host = _host;
    _surface.accessibilityLabel = @"Terminal";
    _surface.wantsLayer = YES;
    _surface.layer.masksToBounds = YES;
    [window.contentView addSubview:_surface];
    if (![_surface attachDark:_dark]) {
        [self stop];
        return NO;
    }
    _restoreFocus = YES;
    return YES;
}

- (BOOL)reset {
    NSWindow *window = _surface.window;
    if (!window) return NO;
    NSRect rect = _surface.frame;
    BOOL hidden = _surface.hidden;
    BOOL focused = window.firstResponder == _surface;
    BOOL restore = _restoreFocus;
    [self stop];
    if (![self mount:window rect:rect]) return NO;
    _surface.hidden = hidden;
    _restoreFocus = restore;
    if (focused && !hidden) [window makeFirstResponder:_surface];
    return YES;
}

- (void)stop {
    NSWindow *window = _surface.window;
    if (window && window.firstResponder == _surface) {
        [window makeFirstResponder:_previous ?: window.contentView];
    }
    [_surface closeTerminal];
    [_surface removeFromSuperview];
    _surface = nil;
}

@end

static NSWindow *consoleWindow(uint64_t host) {
    if (!host || !NSThread.isMainThread) return nil;
    return (__bridge NSWindow *)blood_mac_nswindow(host);
}

static BloodConsolePane *activeConsole(uint64_t host, uint64_t visit) {
    NSWindow *window = consoleWindow(host);
    BloodConsolePane *pane = window ? objc_getAssociatedObject(window, &consoleKey) : nil;
    return visit && pane.visit == visit && pane.surface.window == window ? pane : nil;
}

static NSRect terminalRect(NSView *view, const float *p) {
    CGFloat y = view.isFlipped ? NSMinY(view.bounds) + p[1] : NSMaxY(view.bounds) - p[1] - p[3];
    return NSMakeRect(NSMinX(view.bounds) + p[0], y, p[2], p[3]);
}

uint64_t codevisor_console_available(void) { return 1; }

void codevisor_console_stop(uint64_t host) {
    NSWindow *window = consoleWindow(host);
    if (!window) return;
    BloodConsolePane *pane = objc_getAssociatedObject(window, &consoleKey);
    [pane stop];
    objc_setAssociatedObject(window, &consoleKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

uint64_t codevisor_console_place(uint64_t host, uint64_t visit, const float *geometry, uint64_t length, uint64_t mode) {
    NSWindow *window = consoleWindow(host);
    NSView *view = window.contentView;
    if (!view || !visit || !geometry || length != 8 || mode > 7) return 0;
    for (int i = 0; i < 8; ++i) if (!isfinite(geometry[i])) return 0;
    NSRect rect = terminalRect(view, geometry);
    NSRect clip = NSIntersectionRect(view.bounds, NSIntersectionRect(rect, terminalRect(view, geometry+4)));
    BOOL hidden = !(mode & 1) || NSWidth(clip) < 36 || NSHeight(clip) < 24;
    BloodConsolePane *pane = activeConsole(host, visit);
    if (!pane) {
        codevisor_console_stop(host);
        pane = [BloodConsolePane new];
        pane.host = host;
        pane.visit = visit;
        pane.dark = (mode & 2) != 0;
        if (![pane mount:window rect:hidden ? NSMakeRect(0, 0, 640, 384) : clip]) return 0;
        objc_setAssociatedObject(window, &consoleKey, pane, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    BloodTerminalSurface *surface = pane.surface;
    if (surface.overflow) return 0;
    if (hidden && window.firstResponder == surface) {
        pane.restoreFocus = YES;
        [window makeFirstResponder:pane.previous ?: view];
    }
    if (!hidden && !NSEqualRects(surface.frame, clip)) surface.frame = clip;
    if (surface.hidden != hidden) surface.hidden = hidden;
    if (pane.dark != ((mode & 2) != 0)) {
        pane.dark = !pane.dark;
        if (![surface attachDark:pane.dark]) return 0;
    }
    if (mode & 4) [surface finishInput];
    [surface layoutTerminal];
    if (!hidden && pane.restoreFocus) {
        pane.restoreFocus = NO;
        [window makeFirstResponder:surface];
    }
    uint64_t focus = !hidden && window.isKeyWindow && window.firstResponder == surface;
    return (focus << 32) | ((uint64_t)surface.rows << 16) | surface.columns;
}

uint64_t codevisor_console_take(uint64_t host, uint64_t visit, uint8_t *out, uint64_t capacity) {
    BloodTerminalSurface *surface = activeConsole(host, visit).surface;
    if (!surface || surface.hidden || !out || capacity < 349544 || surface.overflow) return UINT64_MAX;
    NSData *data = [surface takeInput:262156];
    if (!data.length) return 0;
    NSData *encoded = [data base64EncodedDataWithOptions:0];
    if (encoded.length > capacity) return UINT64_MAX;
    memcpy(out, encoded.bytes, encoded.length);
    uint64_t kind = data.length > 32768 ? 2 : !surface.recentInput;
    return encoded.length | (kind << 32);
}

uint64_t codevisor_console_feed(uint64_t host, uint64_t visit, const uint8_t *bytes, uint64_t length) {
    BloodConsolePane *pane = activeConsole(host, visit);
    if (!pane || !bytes || !length || length > 262144) return 0;
    NSData *encoded = [NSData dataWithBytes:bytes length:length];
    NSData *frames = [[NSData alloc] initWithBase64EncodedData:encoded options:0];
    if (!frames.length) return 0;
    const uint8_t *p = frames.bytes;
    NSUInteger at = 0;
    while (at < frames.length) {
        if (frames.length - at < 5) return 0;
        uint8_t kind = p[at++];
        if (kind < 1 || kind > 3) return 0;
        uint32_t count;
        memcpy(&count, p + at, sizeof(count));
        at += sizeof(count);
        count = CFSwapInt32BigToHost(count);
        if (count > frames.length - at) return 0;
        if (kind == 2 && ![pane reset]) return 0;
        if (count) [pane.surface receiveBytes:[frames subdataWithRange:NSMakeRange(at, count)] replay:kind != 1];
        if (pane.surface.overflow) return 0;
        at += count;
    }
    return 1;
}
