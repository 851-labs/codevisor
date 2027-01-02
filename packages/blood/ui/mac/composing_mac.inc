// Composed text without an input method, for trials and tests. Included by shell_mac.m.

static NSString *utf8_string(const uint8_t *text, uint64_t len) {
    return [[NSString alloc] initWithBytes:text length:len encoding:NSUTF8StringEncoding];
}

// Marks `text` as an input method does, with its clause `from..to` in bytes, or inserts it when `from` is after `to`.
// Gives whether something in the window takes text.
uint64_t blood_ui_compose_private(uint64_t host, const uint8_t *text, uint64_t len, uint64_t from, uint64_t to) {
    {
        BORROW_SHELL(s, host);
        if (!s || s->ime_cursor.active == 0u) return 0;
    }
    NSString *all = utf8_string(text, len);
    if (!all || (from <= to && to > len)) return 0;
    // An app without a window has no view to ask.
    UiMetalView *view = [[UiMetalView alloc] initWithFrame:NSZeroRect];
    view.shellHandle = host;
    const NSRange selection = NSMakeRange(NSNotFound, 0);
    if (from > to) [view insertText:all replacementRange:selection];
    else {
        NSString *before = utf8_string(text, from), *clause = utf8_string(text + from, to - from);
        if (before && clause) [view setMarkedText:all selectedRange:NSMakeRange(before.length, clause.length) replacementRange:selection];
    }
    view.shellHandle = 0;
    return 1;
}
