// How the Mac looks right now, for look.blood: appearance, accent, accessibility options, scroll
// bars, and the system colors resolved for this window. Included at the end of shell_mac.m.
//
// The order of look_color() is that of ui.SystemColors in look.blood.
// The numbers of `look.blood`.
enum {
    LOOK_DARK = 1u, LOOK_CONTRAST = 2u, LOOK_REDUCE_MOTION = 4u, LOOK_REDUCE_TRANSPARENCY = 8u,
    LOOK_OVERLAY_SCROLLERS = 16u, LOOK_SCROLLER_JUMPS = 32u, LOOK_KEY = 64u, LOOK_ACTIVE = 128u,
    LOOK_KEYBOARD_NAVIGATION = 256u, LOOK_DIFFERENTIATE = 512u, LOOK_NO_BUTTONS = 1024u, LOOK_MAC_26 = 2048u,
    LOOK_READ = 1u << 31,
};
enum { LOOK_COLORS = 32 };
enum { LOOK_REPLAY_CLICK_MS = 500 };  // ui.DOUBLE_CLICK_NS

static NSColor *look_color(uint32_t i) {
    switch (i) {
        case 0: return NSColor.labelColor;
        case 1: return NSColor.secondaryLabelColor;
        case 2: return NSColor.tertiaryLabelColor;
        case 3: return NSColor.quaternaryLabelColor;
        case 4: return NSColor.textColor;
        case 5: return NSColor.placeholderTextColor;
        case 6: return NSColor.disabledControlTextColor;
        case 7: return NSColor.linkColor;
        case 8: return NSColor.separatorColor;
        case 9: return NSColor.windowBackgroundColor;
        case 10: return NSColor.textBackgroundColor;
        case 11: return NSColor.underPageBackgroundColor;
        case 12: return NSColor.controlBackgroundColor;
        case 13: return NSColor.controlColor;
        case 14: return NSColor.systemFillColor;
        case 15: return NSColor.secondarySystemFillColor;
        case 16: return NSColor.tertiarySystemFillColor;
        case 17: return NSColor.quaternarySystemFillColor;
        case 18: return NSColor.quinarySystemFillColor;
        case 19: return NSColor.controlAccentColor;
        case 20: return NSColor.selectedContentBackgroundColor;
        case 21: return NSColor.unemphasizedSelectedContentBackgroundColor;
        case 22: return NSColor.alternateSelectedControlTextColor;
        case 23: return NSColor.selectedTextBackgroundColor;
        case 24: return NSColor.unemphasizedSelectedTextBackgroundColor;
        case 25: return NSColor.keyboardFocusIndicatorColor;
        case 26: return NSColor.findHighlightColor;
        case 27: return NSColor.systemRedColor;
        case 28: return NSColor.systemOrangeColor;
        case 29: return NSColor.systemYellowColor;
        case 30: return NSColor.systemGreenColor;
        case 31: return NSColor.systemBlueColor;
        default: return NSColor.clearColor;
    }
}

// Tells the window's event loop that something above changed. One event waits at a time.
@interface UiLookObserver : NSObject
@property uint64_t shellHandle;
@property bool pending;
@end
static void *g_look_context = &g_look_context;
@implementation UiLookObserver
- (instancetype)initWithShell:(uint64_t)host window:(NSWindow *)win {
    if (!(self = [super init])) return nil;
    _shellHandle = host;
    NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
    SEL changed = @selector(changed:);
    for (NSNotificationName n in @[ NSWindowDidBecomeKeyNotification, NSWindowDidResignKeyNotification,
                                    NSWindowDidBecomeMainNotification, NSWindowDidResignMainNotification,
                                    NSWindowDidEnterFullScreenNotification, NSWindowDidExitFullScreenNotification ]) {
        [nc addObserver:self selector:changed name:n object:win];
    }
    for (NSNotificationName n in @[ NSSystemColorsDidChangeNotification, NSPreferredScrollerStyleDidChangeNotification,
                                    NSTextInputContextKeyboardSelectionDidChangeNotification,
                                    NSApplicationDidBecomeActiveNotification, NSApplicationDidResignActiveNotification ]) {
        [nc addObserver:self selector:changed name:n object:nil];
    }
    [NSWorkspace.sharedWorkspace.notificationCenter addObserver:self selector:changed
        name:NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification object:nil];
    // The window follows the app unless it was given an appearance of its own.
    [NSApp addObserver:self forKeyPath:@"effectiveAppearance" options:0 context:g_look_context];
    return self;
}
- (void)dealloc {
    [NSApp removeObserver:self forKeyPath:@"effectiveAppearance" context:g_look_context];
    [NSNotificationCenter.defaultCenter removeObserver:self];
    [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:self];
}
- (void)observeValueForKeyPath:(NSString *)path ofObject:(id)object change:(NSDictionary *)change context:(void *)context {
    if (context == g_look_context) [self changed:nil];
    else [super observeValueForKeyPath:path ofObject:object change:change context:context];
}
- (void)changed:(NSNotification *)n {
    (void)n;
    if (![NSThread isMainThread]) {
        __weak UiLookObserver *me = self;
        dispatch_async(dispatch_get_main_queue(), ^{ [me changed:nil]; });
        return;
    }
    if (self.pending) return;
    BORROW_SHELL(s, self.shellHandle);
    if (!s) return;
    self.pending = inbox_push(s, (HostEvent){ .kind = UI_EV_LOOK, .t_ns = shell_now_ns(s) });
    post_wakeup_event();
}
@end

static const char g_look_observer_key;

// MISO_LOOK forces options for captures and tests, separated by commas: contrast, reduce-motion,
// reduce-transparency, differentiate, legacy-scrollers, inactive, full-screen, macos-26, and desktop-tint for a window that stays
// behind others. System colors keep their real values.
static bool look_forced(const char *word) {
    const char *all = getenv("MISO_LOOK");
    size_t n = strlen(word);
    for (const char *p = all; p && (p = strstr(p, word)); p += n) {
        if ((p == all || p[-1] == ',') && (p[n] == ',' || p[n] == '\0')) return true;
    }
    return false;
}

static float look_linear(CGFloat encoded) {
    double c = fabs(encoded), l = c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4);
    return (float)copysign(l, encoded);
}

#include "tint_mac.inc"

// Keyboard Navigation and the double-click time of System Settings, in the bits that blood_ui_look returns
// them in. Replays behave the same on every Mac.
static uint64_t look_input(const MacShell *s) {
    if (s->headless || getenv("MISO_BACKGROUND") != NULL) return LOOK_KEYBOARD_NAVIGATION | (uint64_t)LOOK_REPLAY_CLICK_MS << 32;
    uint64_t ms = (uint64_t)llround(NSEvent.doubleClickInterval * 1000.0);
    return (NSApp.isFullKeyboardAccessEnabled ? LOOK_KEYBOARD_NAVIGATION : 0u) | ms << 32;
}

// AppKit reports no change of these, so a press, a Tab and a shortcut ask again before they reach the app. Somebody may
// type on another keyboard now, such as a Japanese one, whose keys type something else.
static void refresh_look_input(MacShell *s) {
    bool same_keys = s->keyboard_type == 0u || s->keyboard_type == LMGetKbdType();
    if (s->headless || (s->look_input == look_input(s) && same_keys)) return;
    inbox_push(s, (HostEvent){ .kind = UI_EV_LOOK, .t_ns = shell_now_ns(s) });
}

// Multicolor, as on a new Mac, whatever this one is set to: the accent is blue, and folders have their own light blue.
// With blue itself, which is 4, macOS would tint them too. For this process alone, and before AppKit reads its colors.
static void look_pin_accent(void) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
        NSMutableDictionary *own = [[defaults volatileDomainForName:NSArgumentDomain] mutableCopy] ?: [NSMutableDictionary new];
        own[@"AppleAccentColor"] = @(-2);
        own[@"AppleHighlightColor"] = @"0.698039 0.843137 1.000000 Blue";
        [defaults setVolatileDomain:own forName:NSArgumentDomain];
    });
}

// Writes LOOK_COLORS colors as linear sRGB r, g, b, a with straight alpha, and the color of the panes after them where
// the desktop gives it a tint. Returns the flags,
// or 0 when there is no such window. The upper half has the double-click time in milliseconds.
uint64_t blood_ui_look(uint64_t host, float *out, uint64_t count) {
    BORROW_SHELL(s, host);
    if (!s || !out || count < LOOK_COLORS * 4u || ![NSThread isMainThread]) return 0;
    uint32_t flags = LOOK_READ;
    @autoreleasepool {
        NSWindow *win = s->headless ? nil : s->window;
        if (s->headless) look_pin_accent();
        NSAppearance *look = win ? win.effectiveAppearance
            : [NSAppearance appearanceNamed:s->in_pane ? guest_appearance() : s->theme_light ? NSAppearanceNameAqua : NSAppearanceNameDarkAqua];
        NSAppearanceName name = [look bestMatchFromAppearancesWithNames:@[ NSAppearanceNameAqua, NSAppearanceNameDarkAqua ]];
        bool dark = [name isEqualToString:NSAppearanceNameDarkAqua];
        [look performAsCurrentDrawingAppearance:^{
            for (uint32_t i = 0; i < LOOK_COLORS; i++) {
                NSColor *c = [look_color(i) colorUsingColorSpace:NSColorSpace.extendedSRGBColorSpace];
                float *px = out + i * 4u;
                px[0] = c ? look_linear(c.redComponent) : 0.0f;
                px[1] = c ? look_linear(c.greenComponent) : 0.0f;
                px[2] = c ? look_linear(c.blueComponent) : 0.0f;
                px[3] = c ? (float)c.alphaComponent : 0.0f;
            }
            set_content_color(s, NSColor.textBackgroundColor);
        }];
        if (dark) flags |= LOOK_DARK;
        if (win) {
            s->theme_light = !dark;
            UiLookObserver *seen = objc_getAssociatedObject(win, &g_look_observer_key);
            if (seen) seen.pending = false;
            else {
                objc_setAssociatedObject(win, &g_look_observer_key,
                    [[UiLookObserver alloc] initWithShell:host window:win], OBJC_ASSOCIATION_RETAIN_NONATOMIC);
            }
        }
        // A window opened for captures stays behind and never has the keyboard. It shows as if it did.
        bool front = !win || (getenv("MISO_BACKGROUND") != NULL);
        if (s->in_pane) {
            front = false;
            flags |= guest_look_flags();
            guest_look_asked(host);
        }
        else if (look_forced("inactive")) front = false;
        else {
            if (win.isKeyWindow) flags |= LOOK_KEY;
            if (win.isKeyWindow || (win.isMainWindow && NSApp.isActive)) flags |= LOOK_ACTIVE;
        }
        if (front) flags |= LOOK_KEY | LOOK_ACTIVE;

        if ((win.styleMask & NSWindowStyleMaskFullScreen) || look_forced("full-screen")) flags |= LOOK_NO_BUTTONS;

        // The only place that asks for the version. Without a screen it is macOS 27, on every Mac.
        bool is_26 = !s->headless && NSProcessInfo.processInfo.operatingSystemVersion.majorVersion == 26;
        if (is_26 || look_forced("macos-26")) flags |= LOOK_MAC_26;

        // Without a screen every Mac looks the same.
        NSWorkspace *ws = s->headless ? nil : NSWorkspace.sharedWorkspace;
        if (ws.accessibilityDisplayShouldIncreaseContrast || look_forced("contrast")) flags |= LOOK_CONTRAST;
        if (ws.accessibilityDisplayShouldReduceMotion || look_forced("reduce-motion")) flags |= LOOK_REDUCE_MOTION;
        if (ws.accessibilityDisplayShouldReduceTransparency || look_forced("reduce-transparency")) flags |= LOOK_REDUCE_TRANSPARENCY;
        if (ws.accessibilityDisplayShouldDifferentiateWithoutColor || look_forced("differentiate")) flags |= LOOK_DIFFERENTIATE;
        if ((s->headless || NSScroller.preferredScrollerStyle == NSScrollerStyleOverlay) && !look_forced("legacy-scrollers")) flags |= LOOK_OVERLAY_SCROLLERS;
        if (win && dark) tint_apply(s, win, host, (flags & (LOOK_CONTRAST | LOOK_REDUCE_TRANSPARENCY)) != 0u, out, count);
        if (!s->headless && [NSUserDefaults.standardUserDefaults boolForKey:@"AppleScrollerPagingBehavior"]) flags |= LOOK_SCROLLER_JUMPS;
        s->look_input = look_input(s);
    }
    return flags | s->look_input;
}

// 0 follows the system, 1 stays light, 2 stays dark. Everything AppKit draws in the window follows.
uint64_t blood_ui_set_appearance(uint64_t host, uint64_t mode) {
    BORROW_SHELL(s, host);
    if (!s || mode > 2uLL || ![NSThread isMainThread]) return 0;
    @autoreleasepool {
        NSAppearance *own = mode == 0uLL ? nil : [NSAppearance appearanceNamed:mode == 1uLL ? NSAppearanceNameAqua : NSAppearanceNameDarkAqua];
        NSWindow *win = s->headless ? nil : s->window;
        if (!win) {
            if (s->in_pane) guest_wants_look(mode);
            if (mode != 0uLL) s->theme_light = mode == 1uLL;
            (void)inbox_push(s, (HostEvent){ .kind = UI_EV_LOOK, .t_ns = shell_now_ns(s) });
            return 1;
        }
        win.appearance = own;
        NSAppearanceName name = [win.effectiveAppearance bestMatchFromAppearancesWithNames:@[ NSAppearanceNameAqua, NSAppearanceNameDarkAqua ]];
        s->theme_light = ![name isEqualToString:NSAppearanceNameDarkAqua];
        [win invalidateShadow];
        // The app reads the new look before its next frame.
        if (inbox_push(s, (HostEvent){ .kind = UI_EV_LOOK, .t_ns = shell_now_ns(s) })) post_wakeup_event();
    }
    return 1;
}
