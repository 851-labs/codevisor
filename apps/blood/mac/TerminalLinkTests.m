#define BLOOD_TERMINAL_INTERNAL
#import "kit/terminal_surface.h"
#include <assert.h>

void CheckTerminalDrops(void);
uint64_t codevisor_console_place(uint64_t host, uint64_t visit, const float *geometry, uint64_t length, uint64_t mode);
uint64_t codevisor_console_take(uint64_t host, uint64_t visit, uint8_t *out, uint64_t capacity);
uint64_t codevisor_console_feed(uint64_t host, uint64_t visit, const uint8_t *bytes, uint64_t length);
void codevisor_console_park(uint64_t host, uint64_t visit);
void codevisor_console_stop(uint64_t host);

static NSWindow *root;

void *blood_mac_nswindow(uint64_t host) {
    return host == 7 ? (__bridge void *)root : NULL;
}

static void checkSplit(NSWindow *window) {
    root = window;
    const float first[] = {0, 0, 350, 400, 0, 0, 720, 400};
    const float second[] = {360, 0, 350, 400, 0, 0, 720, 400};
    static uint8_t bytes[349544];
    assert(!codevisor_console_place(7, 1, first, 8, 9));
    assert(codevisor_console_place(7, 1, first, 8, 1));
    BloodTerminalSurface *a = (id)window.contentView.subviews.lastObject;
    assert([a isKindOfClass:BloodTerminalSurface.class] && a.acceptsFirstResponder);
    assert(codevisor_console_place(7, 1, first, 8, 9));
    assert(!a.hidden && a.passive && !a.acceptsFirstResponder && ![a hitTest:NSMakePoint(80, 80)]);
    assert(codevisor_console_place(7, 2, second, 8, 1));
    BloodTerminalSurface *b = (id)window.contentView.subviews.lastObject;
    assert([b isKindOfClass:BloodTerminalSurface.class] && b != a && b.acceptsFirstResponder);
    assert(codevisor_console_place(7, 1, first, 8, 11));
    assert(!a.hidden && !b.hidden && window.firstResponder == b);
    assert(codevisor_console_take(7, 1, bytes, sizeof(bytes)) == UINT64_MAX);
    assert(codevisor_console_take(7, 2, bytes, sizeof(bytes)) != UINT64_MAX);
    const uint8_t reset[] = "AgAAAANvbmU=";
    assert(codevisor_console_feed(7, 1, reset, sizeof(reset) - 1));
    BloodTerminalSurface *c = (id)window.contentView.subviews.lastObject;
    assert(!a.window && [c isKindOfClass:BloodTerminalSurface.class]);
    assert(c.passive && !c.hidden && !c.acceptsFirstResponder && window.firstResponder == b);
    assert(codevisor_console_place(7, 2, second, 8, 9));
    assert(codevisor_console_place(7, 1, first, 8, 1));
    assert(!c.passive && c.acceptsFirstResponder && window.firstResponder == c);
    assert(b.passive && !b.hidden && !b.acceptsFirstResponder);
    assert(codevisor_console_take(7, 2, bytes, sizeof(bytes)) == UINT64_MAX);
    codevisor_console_park(7, 2);
    assert(b.hidden && !c.hidden);
    codevisor_console_stop(7);
    assert(!c.window && !b.window);
    root = nil;
}

@interface BloodGhostty (QueuedInput)
- (void)appendInput:(const uint8_t *)bytes length:(size_t)length;
@end

static NSEvent *key(NSString *text, NSEventModifierFlags flags, BOOL repeated) {
    return [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:flags
        timestamp:1 windowNumber:0 context:nil characters:text charactersIgnoringModifiers:text
        isARepeat:repeated keyCode:40];
}

static void checkClear(BloodGhostty *host) {
    NSEventModifierFlags command = NSEventModifierFlagCommand;
    assert(![host clearShortcut:key(@"k", 0, NO)]);
    assert(![host clearShortcut:key(@"c", command, NO)]);
    assert(![host clearShortcut:key(@"k", command | NSEventModifierFlagShift, NO)]);
    assert([host clearShortcut:key(@"k", command, YES)]);
    assert(![host takeClear]);
    [host appendInput:(const uint8_t *)"first" length:5];
    assert([host clearShortcut:key(@"k", command, NO)]);
    [host appendInput:(const uint8_t *)"next" length:4];
    assert(![host takeClear]);
    assert([[host takeInput:100] isEqual:[@"first" dataUsingEncoding:NSUTF8StringEncoding]]);
    assert(![host takeInput:100].length);
    assert([host takeClear] && ![host takeClear]);
    assert([[host takeInput:100] isEqual:[@"next" dataUsingEncoding:NSUTF8StringEncoding]]);
    assert([host clearShortcut:key(@"k", command, NO)]);
    [host cancelClear];
    assert(![host takeClear]);
}

static NSString *follow(BloodGhostty *host, CGFloat scale, unsigned row, BOOL command, BOOL consent) {
    ghostty_surface_t surface = host.surface;
    ghostty_surface_size_s size = ghostty_surface_size(surface);
    ghostty_input_mods_e mods = command ? GHOSTTY_MODS_SUPER : GHOSTTY_MODS_NONE;
    CGFloat x = 10 + 8.5 * size.cell_width_px / scale;
    CGFloat y = 8 + (row + 0.5) * size.cell_height_px / scale;
    ghostty_surface_mouse_pos(surface, x, y, mods);
    ghostty_surface_mouse_button(surface, GHOSTTY_MOUSE_PRESS, GHOSTTY_MOUSE_LEFT, mods);
    if (consent) [host releaseCommandClick:mods];
    else ghostty_surface_mouse_button(surface, GHOSTTY_MOUSE_RELEASE, GHOSTTY_MOUSE_LEFT, mods);
    NSData *data = [host takeLink];
    assert(![host takeLink]);
    return data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
}

static void checkScale(BloodGhostty *host, CGFloat scale) {
    ghostty_surface_set_content_scale(host.surface, scale, scale);
    ghostty_surface_set_size(host.surface, (uint32_t)(720 * scale), (uint32_t)(400 * scale));
    ghostty_surface_set_focus(host.surface, true);
    const char *rows = "\033[2J\033[H  https://example.invalid/aurora?q=blue\r\n"
        "  mailto:someone@example.invalid\r\n"
        "  \033]8;;https://redirect.invalid/\aReview Changes\033]8;;\a\r\n"
        "  http://localhost:8080/path#L4\r\n";
    ghostty_surface_write_buffer_replay(host.surface, (const uint8_t *)rows, strlen(rows));
    assert([follow(host, scale, 0, YES, YES) isEqual:@"https://example.invalid/aurora?q=blue"]);
    assert(!follow(host, scale, 2, YES, YES));
    assert(!follow(host, scale, 1, YES, YES));
    assert(!follow(host, scale, 3, NO, YES));
    assert(!follow(host, scale, 0, YES, NO));
    assert([follow(host, scale, 3, YES, YES) isEqual:@"http://localhost:8080/path#L4"]);
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        assert([BloodGhostty prepare]);
        NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 720, 400)
            styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
        NSView *canvas = [[NSView alloc] initWithFrame:window.contentView.bounds];
        [window.contentView addSubview:canvas];
        BloodGhostty *host = [[BloodGhostty alloc] initWithCanvas:canvas dark:NO];
        assert(host.surface);
        CheckTerminalDrops();
        checkClear(host);
        checkScale(host, 1.0);
        checkScale(host, 2.0);
        [host close];
        checkSplit(window);
        puts("Terminal links passed");
    }
    return 0;
}
