#import "answers.h"

#import <AppKit/AppKit.h>

static NSWindow *windowWith(NSString *text) {
    NSRect frame = NSMakeRect(0, 0, 720, 560);
    NSWindow *window = [[NSWindow alloc] initWithContentRect:frame
                                                   styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable
                                                     backing:NSBackingStoreBuffered
                                                       defer:NO];
    NSTextView *view = [[NSTextView alloc] initWithFrame:frame];
    view.editable = NO;
    view.textContainerInset = NSMakeSize(16, 16);
    view.font = [NSFont monospacedSystemFontOfSize:14 weight:NSFontWeightRegular];
    view.string = text;
    window.title = @"Codevisor stand-in, written in Blood";
    window.contentView = view;
    window.releasedWhenClosed = NO;
    return window;
}

void standin_show(const uint8_t *bytes, size_t length) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        app.activationPolicy = NSApplicationActivationPolicyRegular;
        NSWindow *window = windowWith(StandinText(bytes, length));
        [window center];
        [window makeKeyAndOrderFront:nil];
        [app activateIgnoringOtherApps:YES];
        [app run];
    }
}

void standin_hang(void) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        app.activationPolicy = NSApplicationActivationPolicyRegular;
        [windowWith(@"This version hangs.") orderFrontRegardless];
        for (;;) [NSThread sleepForTimeInterval:3600];
    }
}

void standin_crash(void) { abort(); }
