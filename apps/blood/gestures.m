#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include <math.h>
#include <stdint.h>

extern void *blood_mac_nswindow(uint64_t host);

static char gestureKey;
enum { GestureCapacity = 64, Pinch = 1, SmartZoom = 2 };

typedef struct {
    uint64_t kind;
    float x;
    float y;
    float magnification;
} CodevisorGesture;

@interface CodevisorGestures : NSObject
@property(nonatomic, readonly) uint64_t revision;
- (instancetype)initWithWindow:(NSWindow *)window revision:(uint64_t)revision;
- (void)record:(NSEvent *)event;
- (BOOL)acceptsPhase:(NSEventPhase)phase;
- (void)enqueue:(CodevisorGesture)gesture;
- (uint64_t)next:(float *)sample;
- (void)stop;
@end

static NSWindow *gestureWindow(uint64_t host) {
    if (!host || !NSThread.isMainThread) return nil;
    return (__bridge NSWindow *)blood_mac_nswindow(host);
}

uint64_t codevisor_gestures_begin(uint64_t host, uint64_t revision) {
    @autoreleasepool {
        NSWindow *window = gestureWindow(host);
        if (!window) return 0;

        CodevisorGestures *current = objc_getAssociatedObject(window, &gestureKey);
        if (current && current.revision == revision) return 1;
        [current stop];

        CodevisorGestures *gestures = [[CodevisorGestures alloc] initWithWindow:window revision:revision];
        if (!gestures) return 0;
        objc_setAssociatedObject(window, &gestureKey, gestures, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        return 1;
    }
}

uint64_t codevisor_gestures_next(uint64_t host, uint64_t revision, float *sample, uint64_t length) {
    @autoreleasepool {
        if (!sample || length < 3) return 0;
        NSWindow *window = gestureWindow(host);
        if (!window) return 0;

        CodevisorGestures *gestures = objc_getAssociatedObject(window, &gestureKey);
        if (!gestures || gestures.revision != revision) return 0;
        return [gestures next:sample];
    }
}

void codevisor_gestures_stop(uint64_t host) {
    @autoreleasepool {
        NSWindow *window = gestureWindow(host);
        if (!window) return;
        CodevisorGestures *gestures = objc_getAssociatedObject(window, &gestureKey);
        [gestures stop];
    }
}

@implementation CodevisorGestures {
    __weak NSWindow *_window;
    id _monitor;
    CodevisorGesture _queue[GestureCapacity];
    NSUInteger _head;
    NSUInteger _count;
    BOOL _pinching;
}

- (instancetype)initWithWindow:(NSWindow *)window revision:(uint64_t)revision {
    self = [super init];
    if (!self) return nil;
    _window = window;
    _revision = revision;

    __weak CodevisorGestures *weakSelf = self;
    NSEventMask mask = NSEventMaskMagnify | NSEventMaskSmartMagnify;
    _monitor = [NSEvent addLocalMonitorForEventsMatchingMask:mask handler:^NSEvent *(NSEvent *event) {
        [weakSelf record:event];
        return event;
    }];
    if (!_monitor) return nil;
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(windowWillClose:)
        name:NSWindowWillCloseNotification object:window];
    return self;
}

- (void)record:(NSEvent *)event {
    NSWindow *window = _window;
    if (!window || event.window != window) return;
    if (!window.isVisible || window.attachedSheet) return;
    NSWindow *modal = NSApp.modalWindow;
    if (modal && modal != window) return;

    NSView *view = window.contentView;
    if (!view) return;
    NSRect bounds = view.bounds;
    NSPoint point = [view convertPoint:event.locationInWindow fromView:nil];
    float x = point.x - NSMinX(bounds);
    float y = view.isFlipped ? point.y - NSMinY(bounds) : NSMaxY(bounds) - point.y;
    if (!isfinite(x) || !isfinite(y)) return;

    if (event.type == NSEventTypeSmartMagnify) {
        [self enqueue:(CodevisorGesture){ SmartZoom, x, y, 0 }];
        return;
    }
    if (event.type != NSEventTypeMagnify || ![self acceptsPhase:event.phase]) return;
    float delta = event.magnification;
    if (isfinite(delta) && delta != 0) [self enqueue:(CodevisorGesture){ Pinch, x, y, delta }];
}

- (BOOL)acceptsPhase:(NSEventPhase)phase {
    if (phase == NSEventPhaseNone) return YES;
    if (phase & NSEventPhaseBegan) _pinching = YES;
    BOOL accept = _pinching && !(phase & NSEventPhaseCancelled);
    if (phase & (NSEventPhaseEnded | NSEventPhaseCancelled)) _pinching = NO;
    return accept;
}

- (void)enqueue:(CodevisorGesture)gesture {
    if (_count == GestureCapacity) {
        _head = (_head + 1) % GestureCapacity;
        _count--;
    }
    _queue[(_head + _count) % GestureCapacity] = gesture;
    _count++;
}

- (uint64_t)next:(float *)sample {
    if (!_window || !_count) return 0;
    CodevisorGesture gesture = _queue[_head];
    _head = (_head + 1) % GestureCapacity;
    _count--;
    sample[0] = gesture.x;
    sample[1] = gesture.y;
    sample[2] = gesture.magnification;
    return gesture.kind;
}

- (void)windowWillClose:(NSNotification *)notification {
    if (notification.object == _window) [self stop];
}

- (void)stop {
    id monitor = _monitor;
    if (!monitor) return;
    NSWindow *window = _window;
    _monitor = nil;
    _window = nil;
    _count = 0;

    [NSNotificationCenter.defaultCenter removeObserver:self];
    [NSEvent removeMonitor:monitor];
    if (window && objc_getAssociatedObject(window, &gestureKey) == self) {
        objc_setAssociatedObject(window, &gestureKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
}

- (void)dealloc {
    if (_monitor) [NSEvent removeMonitor:_monitor];
}

@end
