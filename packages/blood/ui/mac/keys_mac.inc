// What a key press means. Included by shell_mac.m.

static int32_t named_key_code(unsigned short kc);
static bool is_editing_item(NSMenuItem *item);

#ifdef UI_METAL_TEST
// Tests bring the layout to type with, so the person's own input source stays as it is.
static NSData *g_test_layout;
#endif

// The key with the layout's own answer to `flags`.
static NSString *layout_text(NSEvent *e, NSEventModifierFlags flags) {
#ifdef UI_METAL_TEST
    if (g_test_layout) {
        UInt32 dead = 0, state = (flags & NSEventModifierFlagCommand) != 0 ? cmdKey >> 8 : 0;
        UniChar out[8];
        UniCharCount n = 0;
        (void)UCKeyTranslate(g_test_layout.bytes, e.keyCode, kUCKeyActionDown, state, LMGetKbdType(),
                             kUCKeyTranslateNoDeadKeysMask, &dead, 8, &n, out);
        return [NSString stringWithCharacters:out length:n];
    }
#endif
    return [e charactersByApplyingModifiers:flags];
}

// The character that names a chord, lowercase and without Shift: Cmd+Shift+] is ']' and Option+E is 'e'.
// Cyrillic, Greek and Hebrew layouts, and Dvorak with QWERTY Command, have other letters while Command is
// down, and those are the ones that Command shortcuts go by.
static uint32_t chord_key(NSEvent *e) {
    uint32_t ch = 0u;
    if ((e.modifierFlags & NSEventModifierFlagCommand) != 0) ch = first_scalar(layout_text(e, NSEventModifierFlagCommand));
    if (ch < 32u || ch == 127u) ch = first_scalar(layout_text(e, 0));
    if (ch == 0u) ch = first_scalar(e.charactersIgnoringModifiers);
    return ch >= 'A' && ch <= 'Z' ? ch + 32u : ch;
}

// The layout that the person types with, also below an input method such as Japanese.
static NSData *current_layout(void) {
#ifdef UI_METAL_TEST
    if (g_test_layout) return g_test_layout;
#endif
    TISInputSourceRef source = TISCopyCurrentKeyboardLayoutInputSource();
    if (!source) return nil;
    NSData *layout = (__bridge NSData *)TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData);
    CFRelease(source);
    return layout;
}
// What a key types there with the modifiers of `state`, in Carbon's bits. An accent stands for itself.
static uint32_t key_types(NSData *layout, uint16_t code, UInt32 state) {
    UInt32 dead = 0;
    UniChar out[8];
    UniCharCount n = 0;
    (void)UCKeyTranslate(layout.bytes, code, kUCKeyActionDown, state >> 8, LMGetKbdType(), kUCKeyTranslateNoDeadKeysMask,
                         &dead, 8, &n, out);
    return first_scalar([NSString stringWithCharacters:out length:n]);
}

// The letter a key types past input methods. An accent that waits for its letter stands for itself.
static uint32_t plain_letter(NSEvent *e) {
    uint32_t ch = first_scalar(e.characters);
    NSData *layout = ch != 0u ? nil : current_layout();
    if (!layout) return ch;
    NSEventModifierFlags flags = e.modifierFlags;
    return key_types(layout, e.keyCode, ((flags & NSEventModifierFlagShift) != 0 ? shiftKey : 0)
        | ((flags & NSEventModifierFlagOption) != 0 ? optionKey : 0) | ((flags & NSEventModifierFlagCapsLock) != 0 ? alphaLock : 0));
}

// The keys in the order of ui.KEY_PLACES in ../key_layout.blood.
static const uint8_t g_key_places[] = {
    kVK_ANSI_1, kVK_ANSI_2, kVK_ANSI_3, kVK_ANSI_4, kVK_ANSI_5, kVK_ANSI_6, kVK_ANSI_7, kVK_ANSI_8, kVK_ANSI_9, kVK_ANSI_0,
    kVK_ANSI_Minus, kVK_ANSI_Equal, kVK_ANSI_LeftBracket, kVK_ANSI_RightBracket, kVK_ANSI_Backslash, kVK_ANSI_Semicolon,
    kVK_ANSI_Quote, kVK_ANSI_Comma, kVK_ANSI_Period, kVK_ANSI_Slash, kVK_ANSI_Grave,
    kVK_ANSI_Q, kVK_ANSI_W, kVK_ANSI_E, kVK_ANSI_R, kVK_ANSI_T, kVK_ANSI_Y, kVK_ANSI_U, kVK_ANSI_I, kVK_ANSI_O, kVK_ANSI_P,
    kVK_ANSI_A, kVK_ANSI_S, kVK_ANSI_D, kVK_ANSI_F, kVK_ANSI_G, kVK_ANSI_H, kVK_ANSI_J, kVK_ANSI_K, kVK_ANSI_L,
    kVK_ANSI_Z, kVK_ANSI_X, kVK_ANSI_C, kVK_ANSI_V, kVK_ANSI_B, kVK_ANSI_N, kVK_ANSI_M,
    kVK_ISO_Section, kVK_JIS_Yen, kVK_JIS_Underscore,
};
enum { KEY_PLACES = sizeof g_key_places };
_Static_assert(KEY_PLACES == 50, "ui.KEY_PLACES");

// A window for captures has an American keyboard on every Mac, or the one that MISO_KEYBOARD names, such as German.
static NSData *captured_layout(void) {
    const char *name = getenv("MISO_KEYBOARD");
    if (!name) return nil;
    NSString *wanted = [@"com.apple.keylayout." stringByAppendingString:@(name)];
    for (id one in (NSArray *)CFBridgingRelease(TISCreateInputSourceList(NULL, true))) {
        TISInputSourceRef source = (__bridge TISInputSourceRef)one;
        if (![(__bridge NSString *)TISGetInputSourceProperty(source, kTISPropertyInputSourceID) isEqualToString:wanted]) continue;
        return (__bridge NSData *)TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData);
    }
    return nil;
}

// With Command down where a layout has other letters then, as in chord_key().
uint64_t blood_ui_key_layout(uint64_t host, uint32_t *out, uint64_t count) {
    BORROW_SHELL(s, host);
    if (!s || !out || count <= KEY_PLACES || ![NSThread isMainThread]) return 0;
    bool captured = s->headless || getenv("MISO_BACKGROUND") != NULL;
#ifdef UI_METAL_TEST
    captured = captured && !g_test_layout;
#endif
    NSData *layout = captured ? captured_layout() : current_layout();
    if (!layout) return 0;
    out[KEY_PLACES] = 0u;
    for (size_t i = 0u; i < KEY_PLACES; i++) {
        uint32_t ch = key_types(layout, g_key_places[i], cmdKey);
        if (ch <= 32u || ch == 127u) ch = key_types(layout, g_key_places[i], 0);
        out[i] = ch <= 32u || ch == 127u ? 0u : ch >= 'A' && ch <= 'Z' ? ch + 32u : ch;
        if (out[KEY_PLACES] == 0u && key_types(layout, g_key_places[i], shiftKey) == '+') out[KEY_PLACES] = out[i];
    }
    s->keyboard_type = LMGetKbdType();
    return 1;
}

static bool event_is_close_key(NSEvent *e) { return chord_key(e) == 'w'; }

// Keys a menu item or the system can have as a shortcut. The arrows, Home and their neighbors count as function
// keys to AppKit, but on their own they move around in the app.
static bool may_be_shortcut(NSEvent *e) {
    NSEventModifierFlags flags = e.modifierFlags;
    if ((flags & (NSEventModifierFlagCommand | NSEventModifierFlagControl)) != 0) return true;
    int32_t named = named_key_code(e.keyCode);
    if (named >= UI_KEY_F1 && named <= UI_KEY_F12) return e.keyCode != kVK_ContextualMenu;
    return named == 0 && (flags & NSEventModifierFlagFunction) != 0;
}

// Cmd+Z, X, C, V and A belong to the text that Metal draws, so the Edit menu doesn't get to see them. One that the
// person gave another shortcut in System Settings no longer has its own.
static bool is_editing_chord(NSEvent *e) {
    NSEventModifierFlags all = NSEventModifierFlagCommand | NSEventModifierFlagShift | NSEventModifierFlagOption
        | NSEventModifierFlagControl;
    for (NSMenuItem *item in g_edit_menu.itemArray) {
        if (!is_editing_item(item) || item.userKeyEquivalent.length > 0) continue;
        if (first_scalar(item.keyEquivalent) == chord_key(e) && item.keyEquivalentModifierMask == (e.modifierFlags & all)) {
            return true;
        }
    }
    return false;
}

// Offers a key to the menu bar and to the system's own shortcuts, such as Cmd+` for the next window. AppKit does
// that on the way to the first responder, and a key nobody took arrives at our view. With other views in the
// window only the menu bar is asked, or a web page below an overlay could take the key.
// `skip_close_key` is for a Cmd chord to a tabbed window that is not the key one: closing would take the wrong one.
static bool menu_takes_key(NSEvent *e, bool skip_close_key, bool alone) {
    if (is_editing_chord(e)) return false;
    bool command = (e.modifierFlags & NSEventModifierFlagCommand) != 0;
    if (skip_close_key && command && event_is_close_key(e)) return false;
    // AppKit swallows Control-Tab even when there is no other native tab to select.
    // Let an explicit menu shortcut win, then leave it for the editor or workspace.
    bool cycle = e.keyCode == kVK_Tab && !command && (e.modifierFlags & NSEventModifierFlagControl) != 0
        && e.window.tabbedWindows.count < 2;
    // Command-period can also disappear into AppKit’s default cancel action.
    bool cancel = command && chord_key(e) == '.';
    if (cycle || cancel || !alone || ![e.window.firstResponder isKindOfClass:UiMetalView.class]) {
        return [NSApp.mainMenu performKeyEquivalent:e];
    }
    g_key_passed_on = false;
    [NSApp sendEvent:e];
    return !g_key_passed_on;
}

// ---- The key bindings a person made for text, in ~/Library/KeyBindings/DefaultKeyBinding.dict
//
// The editors know the standard ones themselves. For a key in that file AppKit is asked for its commands, and each
// arrives at the editor as the standard key for it.

// A key as that file writes it, "^~x" for Control-Option-X, made the same however it is written. Shift stands for
// itself only with letters and with keys that type nothing.
static NSString *binding_name(NSEventModifierFlags flags, NSString *key) {
    NSString *low = key.lowercaseString;
    if (![low isEqualToString:key]) flags |= NSEventModifierFlagShift;
    unichar c = low.length > 0 ? [low characterAtIndex:0] : 0;
    bool symbol = c > 32 && c < 127 && !(c >= 'a' && c <= 'z');
    if (symbol) flags &= ~(NSEventModifierFlags)NSEventModifierFlagShift;
    return [NSString stringWithFormat:@"%s%s%s%s%@", (flags & NSEventModifierFlagCommand) ? "@" : "",
        (flags & NSEventModifierFlagControl) ? "^" : "", (flags & NSEventModifierFlagOption) ? "~" : "",
        (flags & NSEventModifierFlagShift) ? "$" : "", low];
}

static NSDictionary *read_bindings(NSDictionary *file) {
    NSMutableDictionary *all = [NSMutableDictionary dictionary];
    for (NSString *written in file) {
        NSEventModifierFlags flags = 0;
        NSUInteger at = 0;
        for (; at + 1 < written.length; at++) {
            unichar c = [written characterAtIndex:at];
            if (c == '@') flags |= NSEventModifierFlagCommand;
            else if (c == '^') flags |= NSEventModifierFlagControl;
            else if (c == '~') flags |= NSEventModifierFlagOption;
            else if (c == '$') flags |= NSEventModifierFlagShift;
            else if (c != '#') break;  // The number pad.
        }
        if (at + 1 < written.length && [written characterAtIndex:at] == '\\') at++;
        id what = file[written];
        all[binding_name(flags, [written substringFromIndex:at])] =
            [what isKindOfClass:NSDictionary.class] ? read_bindings(what) : @YES;
    }
    return all;
}

// Whether the person's file says what this key does, also as a later key of a sequence that the file starts.
static bool is_bound(NSEvent *e) {
    static NSDictionary *all, *level;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        NSString *path = [NSHomeDirectory() stringByAppendingPathComponent:@"Library/KeyBindings/DefaultKeyBinding.dict"];
        // Most people have none.
        all = read_bindings([NSDictionary dictionaryWithContentsOfFile:path]);
    });
    if (all.count == 0) return false;
    id what = (level ?: all)[binding_name(e.modifierFlags, e.charactersIgnoringModifiers)];
    bool bound = what || level;
    level = [what isKindOfClass:NSDictionary.class] ? what : nil;
    return bound;
}

// Control-Q makes AppKit put the next key into the text as it is, Escape and Return too. The editors have no use
// for that.
static bool quotes_next_key(NSEvent *e) {
    return (e.modifierFlags & NSEventModifierFlagControl) != 0 && chord_key(e) == 'q';
}

// An input method can give a key back as the character that it had before AppKit, such as 0x1F for the Down arrow.
static bool is_control_of_silent_key(NSString *text) {
    return g_silent_key && text.length == 1u && ([text characterAtIndex:0] < 0x20u || [text characterAtIndex:0] == 0x7Fu);
}

// Whether AppKit types the character of a key with Control, or of the Menu key, because no command belongs to it.
// The app may have one.
static bool is_silent_key_text(NSString *text) {
    return g_silent_key && ([text isEqualToString:g_silent_key.characters]
        || [text isEqualToString:g_silent_key.charactersIgnoringModifiers]);
}

static const struct { const char *command; uint32_t mods; int32_t key; } g_commands[] = {
    { "moveLeft:", 0u, 0xF702 }, { "moveRight:", 0u, 0xF703 }, { "moveUp:", 0u, 0xF700 }, { "moveDown:", 0u, 0xF701 },
    { "moveBackward:", 0u, 0xF702 }, { "moveForward:", 0u, 0xF703 },
    { "moveWordLeft:", UI_MOD_OPT, 0xF702 }, { "moveWordRight:", UI_MOD_OPT, 0xF703 },
    { "moveWordBackward:", UI_MOD_OPT, 0xF702 }, { "moveWordForward:", UI_MOD_OPT, 0xF703 },
    { "moveToLeftEndOfLine:", UI_MOD_CMD, 0xF702 }, { "moveToRightEndOfLine:", UI_MOD_CMD, 0xF703 },
    { "moveToBeginningOfLine:", UI_MOD_CMD, 0xF702 }, { "moveToEndOfLine:", UI_MOD_CMD, 0xF703 },
    { "moveToBeginningOfParagraph:", UI_MOD_CTRL, 'a' }, { "moveToEndOfParagraph:", UI_MOD_CTRL, 'e' },
    { "moveParagraphBackward:", UI_MOD_OPT, 0xF700 }, { "moveParagraphForward:", UI_MOD_OPT, 0xF701 },
    { "moveToBeginningOfDocument:", UI_MOD_CMD, 0xF700 }, { "moveToEndOfDocument:", UI_MOD_CMD, 0xF701 },
    { "pageUp:", UI_MOD_OPT, 0xF72C }, { "pageDown:", UI_MOD_OPT, 0xF72D },
    { "scrollPageUp:", 0u, 0xF72C }, { "scrollPageDown:", 0u, 0xF72D },
    { "scrollToBeginningOfDocument:", 0u, 0xF729 }, { "scrollToEndOfDocument:", 0u, 0xF72B },
    { "centerSelectionInVisibleArea:", UI_MOD_CTRL, 'l' },
    { "deleteBackward:", 0u, 127 }, { "deleteForward:", 0u, 0xF728 },
    { "deleteWordBackward:", UI_MOD_OPT, 127 }, { "deleteWordForward:", UI_MOD_OPT, 0xF728 },
    { "deleteToBeginningOfLine:", UI_MOD_CMD, 127 }, { "deleteToEndOfLine:", UI_MOD_CMD, 0xF728 },
    { "deleteToEndOfParagraph:", UI_MOD_CTRL, 'k' }, { "yank:", UI_MOD_CTRL, 'y' }, { "transpose:", UI_MOD_CTRL, 't' },
    { "insertNewline:", 0u, 13 }, { "insertLineBreak:", UI_MOD_SHIFT, 13 },
    { "insertNewlineIgnoringFieldEditor:", UI_MOD_SHIFT, 13 }, { "insertTab:", 0u, 9 },
    { "insertBacktab:", UI_MOD_SHIFT, 9 }, { "selectNextKeyView:", 0u, 9 }, { "selectPreviousKeyView:", UI_MOD_SHIFT, 9 },
    { "cancelOperation:", 0u, 27 }, { "cancel:", 0u, 27 }, { "selectAll:", UI_MOD_CMD, 'a' },
    { "undo:", UI_MOD_CMD, 'z' }, { "redo:", UI_MOD_CMD | UI_MOD_SHIFT, 'z' },
    // These have no key of their own. The order is that of ui.TextCommand.
    { "selectWord:", 0u, UI_KEY_COMMAND }, { "selectLine:", 0u, UI_KEY_COMMAND + 1 },
    { "selectParagraph:", 0u, UI_KEY_COMMAND + 2 }, { "deleteToBeginningOfParagraph:", 0u, UI_KEY_COMMAND + 3 },
    { "uppercaseWord:", 0u, UI_KEY_COMMAND + 4 }, { "lowercaseWord:", 0u, UI_KEY_COMMAND + 5 },
    { "capitalizeWord:", 0u, UI_KEY_COMMAND + 6 }, { "delete:", 0u, 127 },
    { "cut:", UI_MOD_CMD, 'x' }, { "copy:", UI_MOD_CMD, 'c' }, { "paste:", UI_MOD_CMD, 'v' },
};

// A command of the person's own bindings. One the editors don't have does nothing, and neither does noop:.
static void push_command(MacShell *s, SEL selector) {
    NSString *name = NSStringFromSelector(selector);
    uint32_t mods = s->ime_key_repeat ? UI_MOD_REPEAT : 0u;
    if (s->ime_confirmed) mods |= UI_MOD_CONFIRMED;
    if ([name hasSuffix:@"AndModifySelection:"]) {
        name = [name stringByReplacingOccurrencesOfString:@"AndModifySelection:" withString:@":"];
        mods |= UI_MOD_SHIFT;
    }
    for (size_t i = 0u; i < sizeof g_commands / sizeof *g_commands; i++) {
        if (strcmp(name.UTF8String, g_commands[i].command) != 0) continue;
        inbox_push(s, (HostEvent){
            .kind = 7u, .mods = mods | g_commands[i].mods, .a = g_commands[i].key, .t_ns = shell_now_ns(s),
        });
        return;
    }
}

#ifdef UI_METAL_TEST
void ui_shell_test_layout(NSData *layout) { g_test_layout = layout; }
#endif
