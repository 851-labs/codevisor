#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#import "terminal_surface.h"
#include <math.h>

extern void *blood_mac_nswindow(uint64_t host);
static char consoleKey;
static const NSUInteger consoleLimit = 8;

@interface BloodConsolePane : NSObject
@property(nonatomic) uint64_t host;
@property(nonatomic, readonly) BloodTerminalSurface *surface;
@property(nonatomic) BOOL dark;
- (BOOL)mount:(NSWindow *)window rect:(NSRect)rect;
- (BOOL)configure:(uint64_t)mode;
- (void)showWithFocus:(BOOL)focus;
- (void)park;
- (BOOL)reset;
- (void)stop;
@end

@interface BloodConsoleRegistry : NSObject
@property(nonatomic, readonly) NSMutableDictionary<NSNumber *, BloodConsolePane *> *panes;
@property(nonatomic, weak, readonly) BloodConsolePane *active;
- (void)show:(BloodConsolePane *)pane;
- (void)park:(BloodConsolePane *)pane;
@end

@implementation BloodConsoleRegistry

- (instancetype)init {
    if (!(self = [super init])) return nil;
    _panes = [NSMutableDictionary dictionary];
    return self;
}

- (void)show:(BloodConsolePane *)pane {
    if (_active == pane) return;
    [_active park];
    _active = pane;
    if (pane.surface.passive) {
        [pane park];
        pane.surface.passive = NO;
    }
    [pane showWithFocus:YES];
}

- (void)park:(BloodConsolePane *)pane {
    if (_active == pane) [self show:nil];
    else [pane park];
}

@end

@implementation BloodConsolePane {
    __weak NSResponder *_previous;
    BOOL _finished;
}

- (BOOL)mount:(NSWindow *)window rect:(NSRect)rect {
    if (![BloodTerminalSurface prepare]) return NO;
    BloodTerminalSurface *surface = [[BloodDropTerminal alloc] initWithFrame:rect];
    surface.hidden = YES;
    surface.host = _host;
    surface.accessibilityLabel = @"Terminal";
    surface.wantsLayer = YES;
    surface.layer.masksToBounds = YES;
    [window.contentView addSubview:surface];
    if (![surface attachDark:_dark] || surface.overflow) {
        [surface closeTerminal];
        [surface removeFromSuperview];
        return NO;
    }
    if (_finished) [surface finishInput];
    if (_surface) [self stop];
    _surface = surface;
    return YES;
}

- (BOOL)configure:(uint64_t)mode {
    BOOL dark = (mode & 2) != 0;
    if (_dark != dark && ![_surface attachDark:dark]) return NO;
    _dark = dark;
    if ((mode & 4) && !_finished) {
        _finished = YES;
        [_surface finishInput];
    }
    return YES;
}

- (void)showWithFocus:(BOOL)focus {
    NSWindow *window = _surface.window;
    _previous = window.firstResponder;
    _surface.hidden = NO;
    if (focus) [window makeFirstResponder:_surface];
}

- (void)park {
    if (!_surface || _surface.hidden) return;
    NSWindow *window = _surface.window;
    BOOL focused = window.firstResponder == _surface;
    _surface.hidden = YES;
    if (focused && ![window makeFirstResponder:_previous ?: window.contentView]) {
        [window makeFirstResponder:nil];
    }
    _previous = nil;
}

- (BOOL)reset {
    NSWindow *window = _surface.window;
    if (!window) return NO;
    BOOL hidden = _surface.hidden;
    BOOL passive = _surface.passive;
    BOOL focused = window.firstResponder == _surface;
    if (![self mount:window rect:_surface.frame]) return NO;
    _surface.passive = passive;
    if (!hidden) [self showWithFocus:focused && !passive];
    return YES;
}

- (void)stop {
    [self park];
    [_surface closeTerminal];
    [_surface removeFromSuperview];
    _surface = nil;
}

@end

static NSWindow *consoleWindow(uint64_t host) {
    if (!host || !NSThread.isMainThread) return nil;
    return (__bridge NSWindow *)blood_mac_nswindow(host);
}

static BloodConsoleRegistry *consoleRegistry(NSWindow *window) {
    return window ? objc_getAssociatedObject(window, &consoleKey) : nil;
}

static BloodConsoleRegistry *ensureConsoleRegistry(NSWindow *window) {
    BloodConsoleRegistry *registry = consoleRegistry(window);
    if (registry) return registry;
    registry = [BloodConsoleRegistry new];
    objc_setAssociatedObject(window, &consoleKey, registry, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    return registry;
}

static NSRect terminalRect(NSView *view, const float *p) {
    CGFloat y = view.isFlipped ? NSMinY(view.bounds) + p[1] : NSMaxY(view.bounds) - p[1] - p[3];
    return NSMakeRect(NSMinX(view.bounds) + p[0], y, p[2], p[3]);
}

uint64_t codevisor_console_available(void) { return 1; }

void codevisor_console_park(uint64_t host, uint64_t visit) {
    BloodConsoleRegistry *registry = consoleRegistry(consoleWindow(host));
    [registry park:registry.panes[@(visit)]];
}

void codevisor_console_drop(uint64_t host, uint64_t visit) {
    NSWindow *window = consoleWindow(host);
    BloodConsoleRegistry *registry = consoleRegistry(window);
    NSNumber *key = @(visit);
    BloodConsolePane *pane = registry.panes[key];
    if (!pane) return;
    [registry.panes removeObjectForKey:key];
    if (!registry.panes.count) {
        objc_setAssociatedObject(window, &consoleKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    [registry park:pane];
    [pane stop];
}

void codevisor_console_stop(uint64_t host) {
    NSWindow *window = consoleWindow(host);
    if (!window) return;
    BloodConsoleRegistry *registry = consoleRegistry(window);
    objc_setAssociatedObject(window, &consoleKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    for (BloodConsolePane *pane in registry.panes.allValues) [pane stop];
}

uint64_t codevisor_console_place(uint64_t host, uint64_t visit, const float *geometry, uint64_t length, uint64_t mode) {
    NSWindow *window = consoleWindow(host);
    NSView *view = window.contentView;
    if (!view || !visit || !geometry || length != 8 || mode > 15) return 0;
    for (int i = 0; i < 8; ++i) if (!isfinite(geometry[i])) return 0;
    NSRect rect = terminalRect(view, geometry);
    NSRect clip = NSIntersectionRect(view.bounds, NSIntersectionRect(rect, terminalRect(view, geometry+4)));
    BOOL hidden = !(mode & 1) || NSWidth(clip) < 36 || NSHeight(clip) < 24;
    BloodConsoleRegistry *registry = ensureConsoleRegistry(window);
    NSNumber *key = @(visit);
    BloodConsolePane *pane = registry.panes[key];
    if (!pane) {
        if ((mode & 8) || registry.panes.count >= consoleLimit) return 0;
        pane = [BloodConsolePane new];
        pane.host = host;
        pane.dark = (mode & 2) != 0;
        if (![pane mount:window rect:hidden ? NSMakeRect(0, 0, 640, 384) : clip]) return 0;
        registry.panes[key] = pane;
    }
    BloodTerminalSurface *surface = pane.surface;
    if (surface.window != window || surface.overflow || ![pane configure:mode]) return 0;
    if (!hidden && !NSEqualRects(surface.frame, clip)) surface.frame = clip;
    if (hidden) {
        [registry park:pane];
    } else if (mode & 8) {
        if (!surface.passive || surface.hidden) {
            [registry park:pane];
            surface.passive = YES;
            [pane showWithFocus:NO];
        }
    } else {
        [registry show:pane];
    }
    [surface layoutTerminal];
    uint64_t focus = !hidden && window.isKeyWindow && window.firstResponder == surface;
    return (focus << 32) | ((uint64_t)surface.rows << 16) | surface.columns;
}

uint64_t codevisor_console_take(uint64_t host, uint64_t visit, uint8_t *out, uint64_t capacity) {
    NSWindow *window = consoleWindow(host);
    BloodConsoleRegistry *registry = consoleRegistry(window);
    BloodConsolePane *pane = registry.panes[@(visit)];
    if (!pane || pane != registry.active || pane.surface.window != window) return UINT64_MAX;
    BloodTerminalSurface *surface = pane.surface;
    if (surface.hiddenOrHasHiddenAncestor || !out || capacity < 349544 || surface.overflow) return UINT64_MAX;
    if (window.isKeyWindow && window.firstResponder == surface && [(BloodDropTerminal *)surface takeRestart]) return 5ULL << 32;
    if ([surface takeClear]) return 4ULL << 32;
    NSData *link = [surface takeLink];
    if (link.length) {
        memcpy(out, link.bytes, link.length);
        return (3ULL << 32) | link.length;
    }

    NSData *data = [surface takeInput:262156];
    if (!data.length) return 0;
    NSData *encoded = [data base64EncodedDataWithOptions:0];
    if (encoded.length > capacity) return UINT64_MAX;
    memcpy(out, encoded.bytes, encoded.length);
    uint64_t kind = data.length > 32768 ? 2 : !surface.recentInput;
    return encoded.length | (kind << 32);
}

uint64_t codevisor_console_feed(uint64_t host, uint64_t visit, const uint8_t *bytes, uint64_t length) {
    NSWindow *window = consoleWindow(host);
    BloodConsolePane *pane = consoleRegistry(window).panes[@(visit)];
    if (!pane || pane.surface.window != window) return 0;
    if (!bytes || !length || length > 262144) return 0;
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
