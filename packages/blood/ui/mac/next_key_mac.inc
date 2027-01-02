// While the app is in front, one of its windows has the keyboard. AppKit sees to it when one of ours closes, and mostly
// for its own panels. After a window of Chromium, such as the developer tools of a page, none had it: what somebody typed
// went nowhere, and their next click only chose the window.

static NSWindow *next_key_window(NSWindow *besides) {
    __block NSWindow *next = nil;
    // Unlike orderedWindows (scripting API), this includes activating NSPanels.
    [NSApp enumerateWindowsWithOptions:NSWindowListOrderedFrontToBack usingBlock:^(NSWindow *w, BOOL *stop) {
        if (w == besides || !w.isVisible || w.isMiniaturized || !w.canBecomeKeyWindow) return;
        if ((w.collectionBehavior & NSWindowCollectionBehaviorIgnoresCycle) != 0) return;
        if ([w isKindOfClass:NSPanel.class] && (w.styleMask & NSWindowStyleMaskNonactivatingPanel) != 0) return;
        next = w;
        *stop = YES;
    }];
    return next;
}

// A turn after `left` lost the keyboard, when whoever gets it has it.
static void hand_on_keyboard(NSWindow *left) {
    if (!NSApp.isActive || NSApp.keyWindow || NSApp.modalWindow) return;
    NSWindow *next = next_key_window(left);
    if (next.isOnActiveSpace) [next makeKeyWindow];
}
