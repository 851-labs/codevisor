#define BLOOD_TERMINAL_INTERNAL
#import "kit/terminal_surface.h"
#include <assert.h>

void CheckTerminalDrops(void);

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
        puts("Terminal links passed");
    }
    return 0;
}
