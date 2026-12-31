// The real cursor of the process follows what the app says, through everything where AppKit has a hand in it. The
// window only seems to have the keyboard: nothing comes to the front, and the person's pointer isn't moved.
#include "harness.h"
#import <objc/runtime.h>

void *ui_shell_test_nscursor(uint32_t kind);

static uint64_t g_key;      // The window that seems to have the keyboard.
static NSUInteger g_down;   // The buttons that seem to be down.
static NSPoint g_at;

static void pretend(Class cls, SEL name, id block) {
    method_setImplementation(class_getInstanceMethod(cls, name), imp_implementationWithBlock(block));
}
static void mouse(uint64_t host, NSEventType type, double x, double y) {
    NSWindow *win = (__bridge NSWindow *)blood_mac_nswindow(host);
    g_at = NSMakePoint(x, win.contentView.bounds.size.height - y);
    [NSApp postEvent:[NSEvent mouseEventWithType:type location:g_at modifierFlags:0
        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:win.windowNumber context:nil eventNumber:0
        clickCount:type == NSEventTypeMouseMoved ? 0 : 1 pressure:0] atStart:NO];
    take(0u);
}
static bool shows(NSCursor *c) { return NSCursor.currentCursor == c; }
static bool shows_kind(uint32_t kind) { return shows((__bridge NSCursor *)ui_shell_test_nscursor(kind)); }
static void say(uint64_t host, uint32_t kind) { CHECK(blood_ui_set_cursor(host, kind) == 1u); }

int main(void) {
    @autoreleasepool {
        start();
        NSCursor *arrow = NSCursor.arrowCursor, *beam = NSCursor.IBeamCursor;
        pretend(NSWindow.class, @selector(isKeyWindow), ^BOOL(NSWindow *w) {
            return g_key != 0u && w == (__bridge NSWindow *)blood_mac_nswindow(g_key);
        });
        pretend(NSApplication.class, @selector(keyWindow), ^NSWindow *(NSApplication *a) {
            (void)a;
            return g_key ? (__bridge NSWindow *)blood_mac_nswindow(g_key) : nil;
        });
        pretend(NSWindow.class, @selector(mouseLocationOutsideOfEventStream), ^NSPoint(NSWindow *w) { (void)w; return g_at; });
        method_setImplementation(class_getClassMethod(NSEvent.class, @selector(pressedMouseButtons)),
            imp_implementationWithBlock(^NSUInteger(id c) { (void)c; return g_down; }));
        g_key = g_host;

        // The two states it got stuck in: an arrow over text, and an I-beam over everything after that.
        mouse(g_host, NSEventTypeMouseMoved, 100, 150);
        say(g_host, UI_CURSOR_TEXT);
        CHECK(shows(beam));
        say(g_host, UI_CURSOR_DEFAULT);
        CHECK(shows(arrow));

        // Another writer has no say for longer than one move.
        say(g_host, UI_CURSOR_TEXT);
        [arrow set];
        mouse(g_host, NSEventTypeMouseMoved, 101, 150);
        CHECK(shows(beam));
        say(g_host, UI_CURSOR_DEFAULT);
        [beam set];
        mouse(g_host, NSEventTypeMouseMoved, 102, 150);
        CHECK(shows(arrow));

        // AppKit builds no rects for the view, and its own question about the cursor gets this answer.
        say(g_host, UI_CURSOR_POINTER);
        [arrow set];
        NSView *view = g_window.contentView.subviews.firstObject ?: g_window.contentView;
        [view cursorUpdate:[NSEvent enterExitEventWithType:NSEventTypeCursorUpdate location:g_at modifierFlags:0 timestamp:0
            windowNumber:g_window.windowNumber context:nil eventNumber:0 trackingNumber:0 userData:NULL]];
        CHECK(shows(NSCursor.pointingHandCursor));

        // A held divider keeps its shape outside of the window, and can turn one-way there.
        say(g_host, UI_CURSOR_RESIZE_EW);
        g_down = 1u;
        mouse(g_host, NSEventTypeLeftMouseDown, 103, 150);
        CHECK(shows_kind(UI_CURSOR_RESIZE_EW));
        mouse(g_host, NSEventTypeLeftMouseDragged, -60, 150);
        [arrow set];
        mouse(g_host, NSEventTypeLeftMouseDragged, -70, 150);
        CHECK(shows_kind(UI_CURSOR_RESIZE_EW));
        say(g_host, UI_CURSOR_RESIZE_RIGHT);
        CHECK(shows_kind(UI_CURSOR_RESIZE_RIGHT));
        g_down = 0u;
        mouse(g_host, NSEventTypeLeftMouseUp, -70, 150);
        CHECK(shows(arrow));

        // Beside the window, and along its edges, it is not ours.
        say(g_host, UI_CURSOR_TEXT);
        CHECK(shows(arrow));
        mouse(g_host, NSEventTypeMouseMoved, 100, 150);
        CHECK(shows(beam));
        mouse(g_host, NSEventTypeMouseMoved, 1, 150);
        CHECK(shows(arrow));
        [NSCursor.columnResizeCursor set];
        NSCursor *frame = NSCursor.currentCursor;
        mouse(g_host, NSEventTypeMouseMoved, 2, 150);
        CHECK(shows(frame));
        mouse(g_host, NSEventTypeMouseMoved, 100, 150);
        CHECK(shows(beam));

        // It leaves the content.
        [view mouseExited:[NSEvent enterExitEventWithType:NSEventTypeMouseExited location:g_at modifierFlags:0 timestamp:0
            windowNumber:g_window.windowNumber context:nil eventNumber:0 trackingNumber:0 userData:NULL]];
        CHECK(shows(arrow));
        mouse(g_host, NSEventTypeMouseMoved, 100, 150);
        CHECK(shows(beam));

        // A menu has the pointer while it is open, and gives it back.
        [NSNotificationCenter.defaultCenter postNotificationName:NSMenuDidBeginTrackingNotification object:nil];
        [arrow set];
        say(g_host, UI_CURSOR_POINTER);
        CHECK(shows(arrow));
        [NSNotificationCenter.defaultCenter postNotificationName:NSMenuDidEndTrackingNotification object:nil];
        take(0u);
        CHECK(shows(NSCursor.pointingHandCursor));

        // Another window gets the keyboard, and then this one again, under a pointer that rests.
        uint64_t other = open_window();
        say(g_host, UI_CURSOR_TEXT);
        [g_window.delegate windowDidResignKey:[NSNotification notificationWithName:NSWindowDidResignKeyNotification object:g_window]];
        g_key = other;
        CHECK(shows(arrow));
        say(g_host, UI_CURSOR_POINTER);
        CHECK(shows(arrow));
        mouse(g_host, NSEventTypeMouseMoved, 100, 150);
        CHECK(shows(arrow));
        say(other, UI_CURSOR_TEXT);
        mouse(other, NSEventTypeMouseMoved, 100, 150);
        CHECK(shows(beam));
        g_key = g_host;
        [g_window.delegate windowDidBecomeKey:[NSNotification notificationWithName:NSWindowDidBecomeKeyNotification object:g_window]];
        take(0u);
        CHECK(shows(NSCursor.pointingHandCursor));
        blood_ui_close(other);

        // The app hears that no button is down, which ends a press whose release was lost.
        [NSApp postEvent:[NSEvent mouseEventWithType:NSEventTypeMouseMoved location:g_at modifierFlags:0 timestamp:0
            windowNumber:g_window.windowNumber context:nil eventNumber:0 clickCount:0 pressure:0] atStart:NO];
        take(3u);
        CHECK(g_count == 1u && (g_got[0].mods & UI_MOVE_FREE) != 0u);
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}
