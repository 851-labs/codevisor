// What a capture needs to know about a window. Included at the end of shell_mac.m.

// The number that `screencapture -l` takes, or 0. A caret is solid in the picture: it blinks again when
// the capture lets the main thread go on.
uint64_t blood_ui_window_number(uint64_t host) {
    BORROW_SHELL(s, host);
    if (!s || !s->window) return 0;
    ui_metal_hold_caret(s->metal, true, false);
    [CATransaction flush];
    dispatch_async(dispatch_get_main_queue(), ^{
        BORROW_SHELL(t, host);
        if (t) shell_sync_caret(t);
    });
    return (uint64_t)s->window.windowNumber;
}

// The most frames a second its display can show, or 0.
uint64_t blood_ui_refresh_hz(uint64_t host) {
    BORROW_SHELL(s, host);
    NSScreen *screen = s && s->window ? (s->window.screen ?: NSScreen.mainScreen) : nil;
    return screen ? (uint64_t)screen.maximumFramesPerSecond : 0;
}

// The room inside the window, in its own points: the width in the upper half.
uint64_t blood_ui_content_size(uint64_t host) {
    BORROW_SHELL(s, host);
    if (!s || !s->window) return 0;
    NSSize size = s->window.contentView.bounds.size;
    double scale = s->ui_scale > 0.0f ? s->ui_scale : 1.0;
    return (uint64_t)lround(size.width / scale) << 32 | (uint32_t)lround(size.height / scale);
}
