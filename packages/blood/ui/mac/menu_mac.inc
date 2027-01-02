// Native menus, alerts and file panels (menu_host.blood). Included at the end of shell_mac.m.
//
// A menu tracks inside a nested run loop, and the call that opens it returns only once it closes.
// So AppKit's side of blood_ui_poll runs on a stack of its own. While a menu is open, an observer of
// that run loop switches back to the caller of poll whenever an event waits or its time is up. The
// window then draws and updates as usual, and the next poll switches to the menu again. Both stacks
// are on the main thread. Each side leaves its autorelease pools balanced before it switches.

#include "host_numbers_mac.h"

// ---- Two stacks

#include "stacks_mac.h"

static struct {
    bool made;     // The second stack is there.
    bool running;  // AppKit's stack is the current one.
    bool busy;     // A pump has started and has not returned.
    void (^pump)(void);
    uint64_t until;
} g_appkit;

static void appkit_stack_main(void) {
    for (;;) {
        // The block goes at the end of this scope, before the switch.
        {
            void (^pump)(void) = g_appkit.pump;
            g_appkit.pump = nil;
            // Nothing can be caught beyond this stack, so an exception has to be reported here.
            @try { pump(); }
            @catch (NSException *e) { NSLog(@"%@\n%@", e, e.callStackSymbols); abort(); }
        }
        g_appkit.busy = false;
        ui_stack_leave();
    }
}

static bool make_appkit_stack(void) {
    if (!g_appkit.made) g_appkit.made = ui_stack_make(appkit_stack_main);
    return g_appkit.made;
}

// Runs `pump`, or continues the one that a menu holds. Returns early only while a menu is open.
static void run_appkit_pump(uint64_t wait_ms, void (^pump)(void)) {
    if (![NSThread isMainThread] || g_appkit.running || !make_appkit_stack()) { pump(); return; }
    if (!g_appkit.busy) { g_appkit.pump = pump; g_appkit.busy = true; }
    g_appkit.until = clock_gettime_nsec_np(CLOCK_UPTIME_RAW) + wait_ms * 1000000uLL;
    g_appkit.running = true;
    ui_stack_enter();
    g_appkit.running = false;
}

static void yield_to_caller(void) {
    if (!g_appkit.running || tl_live_poll.in_callback) return;
    bool in_send = tl_live_poll.in_appkit_send;
    ui_stack_leave();
    tl_live_poll.in_appkit_send = in_send;
}

// ---- Tracking

static uint32_t g_menus_tracking;
static CFRunLoopObserverRef g_menu_observer;
static CFRunLoopTimerRef g_menu_timer;

static uint32_t g_loop_shares;

static bool menu_is_tracking(void) { return g_menus_tracking > 0; }
static bool loop_is_shared(void) { return g_loop_shares > 0; }

// From here to `unshare_loop`, the nested run loop hands the time back to the caller of poll.
static void share_loop(void) {
    if (g_loop_shares++ > 0) return;
    g_menu_observer = CFRunLoopObserverCreateWithHandler(NULL, kCFRunLoopBeforeWaiting, true, 0, ^(CFRunLoopObserverRef o, CFRunLoopActivity a) {
        (void)o; (void)a;
        if (any_live_inbox_pending() || clock_gettime_nsec_np(CLOCK_UPTIME_RAW) >= g_appkit.until) yield_to_caller();
    });
    CFRunLoopAddObserver(CFRunLoopGetMain(), g_menu_observer, kCFRunLoopCommonModes);
    // Wakes the run loop, so a poll's time runs out even when nothing else happens.
    g_menu_timer = CFRunLoopTimerCreateWithHandler(NULL, CFAbsoluteTimeGetCurrent(), 1.0 / 60.0, 0, 0, ^(CFRunLoopTimerRef t) { (void)t; });
    CFRunLoopAddTimer(CFRunLoopGetMain(), g_menu_timer, kCFRunLoopCommonModes);
}

static void unshare_loop(void) {
    if (g_loop_shares == 0 || --g_loop_shares > 0) return;
    CFRunLoopObserverInvalidate(g_menu_observer);
    CFRelease(g_menu_observer);
    g_menu_observer = NULL;
    CFRunLoopTimerInvalidate(g_menu_timer);
    CFRelease(g_menu_timer);
    g_menu_timer = NULL;
}

static void watch_menu_tracking(void) {
    static bool watching;
    if (watching) return;
    watching = true;
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center addObserverForName:NSMenuDidBeginTrackingNotification object:nil queue:nil usingBlock:^(NSNotification *n) { (void)n; g_menus_tracking++; share_loop(); }];
    [center addObserverForName:NSMenuDidEndTrackingNotification object:nil queue:nil usingBlock:^(NSNotification *n) {
        (void)n;
        if (g_menus_tracking == 0) return;
        g_menus_tracking--;
        unshare_loop();
        cursor_apply_soon();
    }];
}

// Dragging the edge of a window runs a nested loop too. If the app parked the window it follows the edge from
// inside that loop (dispatch_live_modal_event). All windows go on working beside it, as they do under a menu.
static uint64_t g_resizing_host;

static void share_loop_for_resize(uint64_t host) {
    if (g_resizing_host != 0uLL) return;
    g_resizing_host = host;
    share_loop();
}

static void unshare_loop_for_resize(uint64_t host) {
    if (host == 0uLL || g_resizing_host != host) return;
    g_resizing_host = 0uLL;
    unshare_loop();
}

// A window that zooms goes to its new size inside of one call, which never waits, so the observer above never runs.
// Therefore the app draws each step as soon as the window has that size, and the edge that is dragged does the same.
static void draw_step_of_resize(uint64_t host) {
    if (host == 0uLL || g_resizing_host != host || !any_live_inbox_pending()) return;
    yield_to_caller();
}

// ---- Presses

static bool g_control_press;

// The modifiers of a press with its button (`UI_BUTTON_MASK`). A Control-click is a right click.
static uint32_t press_mods(NSEvent *e) {
    uint32_t mods = translate_mods(e.modifierFlags);
    if (e.type == NSEventTypeRightMouseDown) return mods | (UI_BUTTON_RIGHT << UI_BUTTON_SHIFT);
    if (e.type == NSEventTypeOtherMouseDown) return mods | (UI_BUTTON_MIDDLE << UI_BUTTON_SHIFT);
    g_control_press = (mods & 8u) != 0;
    return g_control_press ? mods | (UI_BUTTON_RIGHT << UI_BUTTON_SHIFT) : mods;
}

// A Control-click opens its menu in a window behind too, as a right click does.
static uint32_t first_press_mods(NSEvent *e, bool first) {
    uint32_t mods = press_mods(e);
    return first && !g_control_press ? mods | UI_PRESS_FIRST : mods;
}

static uint32_t release_mods(NSEvent *e) {
    if (e.type == NSEventTypeRightMouseUp) return UI_BUTTON_RIGHT << UI_BUTTON_SHIFT;
    if (e.type == NSEventTypeOtherMouseUp) return UI_BUTTON_MIDDLE << UI_BUTTON_SHIFT;
    bool right = g_control_press;
    g_control_press = false;
    return right ? UI_BUTTON_RIGHT << UI_BUTTON_SHIFT : 0u;
}

static void push_button(uint64_t host, NSView *view, NSEvent *e, uint32_t kind) {
    BORROW_SHELL(s, host);
    if (!s) return;
    double inv_ui = (s->ui_scale > 0.0f) ? (1.0 / (double)s->ui_scale) : 1.0;
    NSPoint pt = [view convertPoint:e.locationInWindow fromView:nil];
    inbox_push(s, (HostEvent){
        .kind = kind,
        .mods = kind == 4u ? press_mods(e) : release_mods(e),
        .a = (int32_t)lround(pt.x * inv_ui * 16.0),
        .b = (int32_t)lround(pt.y * inv_ui * 16.0),
        .t_ns = shell_now_ns(s),
    });
}

// ---- The Edit menu, for text that Metal draws. The view's own copy:, paste: and so on send the keys.

@implementation UiMetalView (Editing)
- (BOOL)validateMenuItem:(NSMenuItem *)item {
    if (item.action == @selector(selectAll:)) return YES;
    BORROW_SHELL(s, self.shellHandle);
    if (!s) return NO;
    if (item.action == @selector(paste:) && !board_has_parcels(clipboard_board(s))) return NO;
    pthread_mutex_lock(&s->mu);
    uint32_t active = s->ime_cursor.active;
    bool elsewhere = (active & UI_IME_ELSEWHERE) != 0u;
    bool editing = active != 0u && !elsewhere;
    bool selected = s->ime_cursor.sel_end != s->ime_cursor.sel_start;
    pthread_mutex_unlock(&s->mu);
    if (item.action == @selector(undo:)) return (active & UI_IME_CAN_UNDO) != 0u;
    if (item.action == @selector(redo:)) return (active & UI_IME_CAN_REDO) != 0u;
    // Text outside an editor can be selected too, and only the app knows whether it is.
    if (item.action == @selector(copy:)) return !editing || selected;
    if (active & UI_IME_READ_ONLY) return NO;
    if (elsewhere) return item.action == @selector(paste:);
    return editing && (selected || item.action != @selector(cut:));
}
@end

// ---- Reading the wire

typedef struct Wire { const uint8_t *at, *end; bool bad; } Wire;
static uint32_t wire_number(Wire *w, size_t bytes) {
    if (w->bad || (size_t)(w->end - w->at) < bytes) { w->bad = true; return 0; }
    uint32_t v = 0;
    for (size_t i = 0; i < bytes; i++) v |= (uint32_t)w->at[i] << (8 * i);
    w->at += bytes;
    return v;
}
// The next struct, or zeros if there is less left.
static void wire_struct(Wire *w, void *out, size_t bytes) {
    memset(out, 0, bytes);
    if (w->bad || (size_t)(w->end - w->at) < bytes) { w->bad = true; return; }
    memcpy(out, w->at, bytes);
    w->at += bytes;
}
// A text of `n` bytes.
static NSString *wire_text_of(Wire *w, size_t n) {
    if (w->bad || (size_t)(w->end - w->at) < n) { w->bad = true; return @""; }
    NSString *text = [[NSString alloc] initWithBytes:w->at length:n encoding:NSUTF8StringEncoding];
    w->at += n;
    return text ?: @"";
}
// A text after its length, which has `bytes` bytes.
static NSString *wire_text(Wire *w, size_t bytes) { return wire_text_of(w, wire_number(w, bytes)); }

// ---- Menus

// To a window's app, or to the one in a pane.
static void push_answer(uint64_t host, uint32_t kind, uint32_t id, uint32_t token) {
    HostEvent answer = { .kind = UI_INBOX_EV_MENU, .mods = kind, .a = (int32_t)id, .b = (int32_t)token, .t_ns = shell_now_ns(NULL) };
    if (tell_pane(host, answer)) return;
    {
        BORROW_SHELL(s, host);
        if (!s) return;
        inbox_push(s, answer);
    }
    post_wakeup_event();
}

@interface UiMenuPick : NSObject
@property uint64_t host;
@property uint32_t kind, token, number;
@property bool enabled, destructive, app_wide;
@property bool later;  // A submenu that is filled when it opens.
@property bool asked;  // The app has been told that it opens.
@property NSString *symbol;
@property NSColor *tint, *under;  // Of the symbol. With `under` it has two parts.
@property bool lit;  // It is on the selection, all in the color of the words there.
@property NSImage *own, *plain;  // What it has off the selection and on it.
@property NSString *title;  // `NSMenuItem.title` has the shortcut too once an attributed title does.
@property NSString *keys;  // Its shortcut, where the title shows it: see `align_shortcuts`.
@property CGFloat keys_end;  // Where that ends, from the start of the title.
@end
@implementation UiMenuPick
@end

// How long the pointer rests on an item before what is in its submenu is asked for. AppKit opens it a little later.
static const NSTimeInterval kLaterAfter = 0.04;

// The popup that is open, or about to open.
static struct { NSMenu *menu; uint64_t host; uint32_t token; bool wanted, answered; } g_popup;

static void light_menu(NSMenu *menu, NSMenuItem *lit);

// pane_menus_mac.inc
static bool pane_chose(uint64_t pane, uint32_t id, uint32_t token);
static bool bar_waits(UiMenuPick *pick);
static void set_menu_bar(uint64_t host, uint32_t token, NSData *wire);

static NSWindow *host_window(uint64_t host) {
    BORROW_SHELL(s, window_host(host));
    return s ? s->window : nil;
}

// The windows of an app share its menu bar. A command goes to the one with the keyboard, or if none has it to the app
// itself. Without a host for that, it goes to the window that set the bar.
static uint64_t bar_host(UiMenuPick *pick) {
    NSWindow *key = NSApp.keyWindow;
    uint64_t host = 0uLL;
    MacShell *s __attribute__((cleanup(shell_borrow_cleanup))) = borrow_shell_for_nswindow(key.sheetParent ?: key, &host);
    return s && !s->is_panel ? host : g_app_host ?: pick.host;
}

// Command-W closes the window in front, also one that isn't ours, such as the developer tools of a web page. The menu
// would close what is open in our window behind it. Chromium gives the menu a key only after the page had it, when it is
// no longer the event of the moment, so the item says which key it has.
static bool closes_other_window(NSMenuItem *item) {
    NSWindow *key = NSApp.keyWindow;
    if (!(item.keyEquivalentModifierMask & NSEventModifierFlagCommand) || first_scalar(item.keyEquivalent.lowercaseString) != 'w') return false;
    if (!(key.styleMask & NSWindowStyleMaskClosable)) return false;
    uint64_t host = 0uLL;
    MacShell *s __attribute__((cleanup(shell_borrow_cleanup))) = borrow_shell_for_nswindow(key.sheetParent ?: key, &host);
    if (s) return false;
    [key performClose:nil];
    return true;
}

// Whether a window has a sheet, one of macOS or one that Metal draws.
static bool has_sheet(uint64_t host) {
    BORROW_SHELL(s, host);
    return s && (s->draws_sheet || s->window.attachedSheet);
}

static bool is_later(UiMenuPick *pick) {
    return [pick isKindOfClass:[UiMenuPick class]] && pick.kind == UI_ANSWER_POPUP && pick.number != 0u && pick.later;
}

@interface UiMenuTarget : NSObject <NSMenuDelegate, NSMenuItemValidation>
@end
@implementation UiMenuTarget
- (void)choose:(NSMenuItem *)item {
    UiMenuPick *pick = item.representedObject;
    if (pick.kind == UI_ANSWER_POPUP) {
        if (g_popup.answered || pick.token != g_popup.token) return;
        g_popup.answered = true;
    }
    // A status item belongs to the app even when its last window closed. Activate during the
    // person's menu selection, before the next turn restores the Dock icon and opens the window.
    if (pick.kind == UI_ANSWER_ITEM && !getenv("MISO_BACKGROUND")) [NSApp activate];
    if (pick.kind == UI_ANSWER_BAR && closes_other_window(item)) return;
    if (pick.kind == UI_ANSWER_BAR && pane_chose(pick.host, pick.number, pick.token)) return;
    push_answer(pick.kind == UI_ANSWER_BAR ? bar_host(pick) : pick.host, pick.kind, pick.number, pick.token);
}
- (BOOL)validateMenuItem:(NSMenuItem *)item {
    UiMenuPick *pick = item.representedObject;
    if (![pick isKindOfClass:[UiMenuPick class]]) return YES;
    // A sheet has to be answered before anything else happens in its window.
    return pick.enabled && (pick.kind != UI_ANSWER_BAR || pick.app_wide || !bar_waits(pick));
}
// Tells the app that a submenu wants its items, once for each time the menu opens.
- (void)askLater:(UiMenuPick *)pick {
    if (pick.asked || g_popup.answered || pick.token != g_popup.token) return;
    pick.asked = true;
    push_answer(pick.host, UI_ANSWER_LATER, pick.number, pick.token);
}
- (void)menuWillOpen:(NSMenu *)menu {
    // A submenu that opens again was closed with a row lit. Not when it closes, since it fades out with that row.
    light_menu(menu, nil);
    NSInteger at = menu.supermenu ? [menu.supermenu indexOfItemWithSubmenu:menu] : -1;
    UiMenuPick *pick = at >= 0 ? [menu.supermenu itemAtIndex:at].representedObject : nil;
    if (is_later(pick)) [self askLater:pick];
}
// A row with an open submenu stays lit without another call, until its menu lights a different one.
- (void)menu:(NSMenu *)menu willHighlightItem:(NSMenuItem *)item {
    light_menu(menu, item);
    [NSObject cancelPreviousPerformRequestsWithTarget:self];
    UiMenuPick *pick = item.representedObject;
    if (is_later(pick)) [self performSelector:@selector(askLater:) withObject:pick afterDelay:kLaterAfter inModes:@[ NSRunLoopCommonModes ]];
}
@end

static UiMenuTarget *menu_target(void) {
    static UiMenuTarget *target;
    if (!target) target = [[UiMenuTarget alloc] init];
    return target;
}

// One of the app's own outlines, from metal_mac.m.
NSImage *ui_outline_image(NSString *name, CGFloat points, NSColor *ink, bool painted);

static NSImage *menu_symbol(NSString *name, NSColor *color, NSColor *under) {
    if (name.length == 0) return nil;
    // MENU_PAINTED
    if ([name hasPrefix:@"+"]) return ui_outline_image([name substringFromIndex:1], 13.0, nil, true);
    if (under) {
        NSImage *back = ui_outline_image([name stringByAppendingString:@".back"], 13.0, under, false);
        NSImage *front = ui_outline_image([name stringByAppendingString:@".front"], 13.0, color, false);
        if (!back || !front) return nil;
        return [NSImage imageWithSize:back.size flipped:NO drawingHandler:^BOOL(NSRect r) {
            [back drawInRect:r];
            [front drawInRect:r];
            return YES;
        }];
    }
    if ([name hasPrefix:@"/"]) {
        // Of a file or an app, in the size that the Finder's menus have. The shared image must keep its own.
        NSImage *icon = [[NSWorkspace.sharedWorkspace iconForFile:name] copy];
        icon.size = NSMakeSize(16, 16);
        return icon;
    }
    NSImage *image = [NSImage imageWithSystemSymbolName:name accessibilityDescription:nil];
    if (!image) return ui_outline_image(name, 13.0, color, false);
    return color ? [image imageWithSymbolConfiguration:[NSImageSymbolConfiguration configurationWithHierarchicalColor:color]] : image;
}

// macOS 27 leaves out the images of all items that don't ask for theirs. The menu bar goes by the Mac.
static void show_menu_image(NSMenuItem *item, uint32_t kind) {
#if defined(__MAC_27_0) && __MAC_OS_X_VERSION_MAX_ALLOWED >= __MAC_27_0
    if (kind == UI_ANSWER_BAR || !item.image) return;
    if (@available(macOS 27.0, *)) item.preferredImageVisibility = NSMenuItemImageVisibilityVisible;
#else
    (void)item;
    (void)kind;
#endif
}

// The title in `ink`, and behind a tab the shortcut in the gray that AppKit has for one. Nil if a plain title will do.
static NSAttributedString *menu_title(UiMenuPick *pick, NSColor *ink) {
    if (!ink && !pick.keys) return nil;
    NSMutableDictionary *look = [@{ NSFontAttributeName : [NSFont menuFontOfSize:0] } mutableCopy];
    if (ink) look[NSForegroundColorAttributeName] = ink;
    if (!pick.keys) return [[NSAttributedString alloc] initWithString:pick.title attributes:look];
    NSMutableParagraphStyle *line = [[NSMutableParagraphStyle alloc] init];
    line.tabStops = @[ [[NSTextTab alloc] initWithTextAlignment:NSTextAlignmentRight location:pick.keys_end options:@{}] ];
    look[NSParagraphStyleAttributeName] = line;
    NSMutableAttributedString *all = [[NSMutableAttributedString alloc] initWithString:[pick.title stringByAppendingString:@"\t"] attributes:look];
    look[NSForegroundColorAttributeName] = NSColor.tertiaryLabelColor;
    [all appendAttributedString:[[NSAttributedString alloc] initWithString:pick.keys attributes:look]];
    return all;
}

// Red and the colors of an icon would be hard to read on the selection, so a lit row has none. AppKit gives a template
// image the color of the words. Icons painted in many colors and those of the Finder keep them, as in our lists.
static void paint_menu_item(NSMenuItem *item, UiMenuPick *pick, bool lit) {
    const bool red = pick.destructive && pick.enabled && !lit;
    pick.lit = lit;
    // An open menu shows nothing at all for a row that had an attributed title and has none anymore, so a red one gets
    // another in the color of the selection.
    NSColor *ink = !pick.destructive || !pick.enabled ? nil : lit ? NSColor.selectedMenuItemTextColor : NSColor.systemRedColor;
    if (!pick.title) pick.title = item.title;
    item.attributedTitle = menu_title(pick, ink);
    if (lit && !pick.plain) pick.plain = menu_symbol(pick.symbol, nil, nil);
    if (!lit && !pick.own) pick.own = menu_symbol(pick.symbol, pick.tint ?: (red ? NSColor.systemRedColor : nil), pick.under);
    item.image = lit ? pick.plain : pick.own;
}

static void light_menu(NSMenu *menu, NSMenuItem *lit) {
    for (NSMenuItem *item in menu.itemArray) {
        UiMenuPick *pick = item.representedObject;
        if (![pick isKindOfClass:[UiMenuPick class]] || !(pick.destructive || pick.tint)) continue;
        const bool on = item == lit && pick.enabled;
        if (pick.lit != on) paint_menu_item(item, pick, on);
    }
}

// The keys of ui.tokens as AppKit writes them in a key equivalent.
static NSString *menu_key(uint32_t code) {
    static const unichar moved[] = { NSInsertFunctionKey, NSDeleteFunctionKey, NSLeftArrowFunctionKey, NSRightArrowFunctionKey, NSUpArrowFunctionKey,
        NSDownArrowFunctionKey, NSPageUpFunctionKey, NSPageDownFunctionKey, NSHomeFunctionKey, NSEndFunctionKey };
    if (code >= 57348u && code < 57358u) return [NSString stringWithCharacters:&moved[code - 57348u] length:1];
    if (code >= 57364u && code < 57376u) { unichar f = (unichar)(NSF1FunctionKey + code - 57364u); return [NSString stringWithCharacters:&f length:1]; }
    if (code == 127u) code = NSBackspaceCharacter;
    uint32_t scalar = NSSwapHostIntToLittle(code);
    return [[NSString alloc] initWithBytes:&scalar length:4 encoding:NSUTF32LittleEndianStringEncoding] ?: @"";
}

enum { kServicesTag = -17 };

static NSMenuItem *standard_item(uint32_t command) {
    static const struct { const char *title, *action, *key; bool shift, option, control, names_app; } all[] = {
        { "Undo", "undo:", "z", .shift = false },
        { "Redo", "redo:", "z", .shift = true },
        { "Cut", "cut:", "x", .shift = false },
        { "Copy", "copy:", "c", .shift = false },
        { "Paste", "paste:", "v", .shift = false },
        { "Select All", "selectAll:", "a", .shift = false },
        { "Hide ", "hide:", "h", .names_app = true },
        { "Hide Others", "hideOtherApplications:", "h", .option = true },
        { "Show All", "unhideAllApplications:", "", .shift = false },
        { "Quit ", "cmdQuit:", "q", .names_app = true },
        { "Close Window", "performClose:", "w", .shift = false },
        { "Minimize", "performMiniaturize:", "m", .shift = false },
        { "Zoom", "performZoom:", "", .shift = false },
        { "Enter Full Screen", "toggleFullScreen:", "f", .control = true },
        { "Bring All to Front", "arrangeInFront:", "", .shift = false },
        { "About ", "orderFrontStandardAboutPanel:", "", .names_app = true },
        { "Services", "submenuAction:", "", .shift = false },
    };
    if (command == 0 || command > sizeof all / sizeof *all) return nil;
    typeof(all[0]) row = all[command - 1];
    NSString *title = @(row.title);
    if (row.names_app) title = [title stringByAppendingString:app_name()];
    NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:title action:sel_registerName(row.action) keyEquivalent:@(row.key)];
    item.keyEquivalentModifierMask = NSEventModifierFlagCommand | (row.shift ? NSEventModifierFlagShift : 0)
        | (row.option ? NSEventModifierFlagOption : 0) | (row.control ? NSEventModifierFlagControl : 0);
    if (command == 10) item.target = g_app_delegate;
    if (command == 17) {
        item.submenu = [[NSMenu alloc] initWithTitle:title];
        item.tag = kServicesTag;
    }
    return item;
}

// Reads the nodes up to the end of `w` or of this submenu.
enum { MENUS_DEEP = 40 };

static NSColor *wire_color(Wire *w) {
    uint32_t r = wire_number(w, 1), g = wire_number(w, 1), b = wire_number(w, 1);
    return [NSColor colorWithSRGBRed:r / 255.0 green:g / 255.0 blue:b / 255.0 alpha:1];
}

// What VoiceOver says for a title with the signs of keys: "Command-Return" for "⌘↩". Nil if it has none.
static NSString *spoken_title(NSString *title) {
    static NSString *const words[][2] = {
        { @"⌃", @"Control-" }, { @"⌥", @"Option-" }, { @"⇧", @"Shift-" }, { @"⌘", @"Command-" }, { @"↩", @"Return" },
    };
    NSString *spoken = title;
    for (size_t i = 0; i < sizeof words / sizeof *words; i++) {
        spoken = [spoken stringByReplacingOccurrencesOfString:words[i][0] withString:words[i][1]];
    }
    return [spoken isEqualToString:title] ? nil : spoken;
}

// The shortcut of an item as AppKit writes it.
static NSString *shortcut_text(NSMenuItem *item) {
    static const struct { unichar key; const char *sign; } named[] = {
        { NSCarriageReturnCharacter, "↩" }, { NSTabCharacter, "⇥" }, { 27, "⎋" }, { ' ', "Space" }, { NSBackspaceCharacter, "⌫" },
        { NSDeleteFunctionKey, "⌦" }, { NSLeftArrowFunctionKey, "←" }, { NSRightArrowFunctionKey, "→" }, { NSUpArrowFunctionKey, "↑" },
        { NSDownArrowFunctionKey, "↓" }, { NSPageUpFunctionKey, "⇞" }, { NSPageDownFunctionKey, "⇟" }, { NSHomeFunctionKey, "↖" },
        { NSEndFunctionKey, "↘" },
    };
    if (item.keyEquivalent.length == 0) return nil;
    NSEventModifierFlags mods = item.keyEquivalentModifierMask;
    unichar key = [item.keyEquivalent characterAtIndex:0];
    NSString *sign = item.keyEquivalent.uppercaseString;
    for (size_t i = 0; i < sizeof named / sizeof *named; i++) if (named[i].key == key) sign = @(named[i].sign);
    if (key >= NSF1FunctionKey && key < NSF1FunctionKey + 12) sign = [NSString stringWithFormat:@"F%d", key - NSF1FunctionKey + 1];
    return [NSString stringWithFormat:@"%@%@%@%@%@", (mods & NSEventModifierFlagControl) ? @"⌃" : @"", (mods & NSEventModifierFlagOption) ? @"⌥" : @"",
        (mods & NSEventModifierFlagShift) ? @"⇧" : @"", (mods & NSEventModifierFlagCommand) ? @"⌘" : @"", sign];
}

// A shortcut of several presses comes behind the title and two spaces, as in the tooltips.
static void take_key_sequence(NSMenuItem *item, UiMenuPick *pick) {
    NSRange gap = [item.title rangeOfString:@"  "];
    if (gap.location == NSNotFound) return;
    NSString *keys = [item.title substringFromIndex:NSMaxRange(gap)];
    if ([keys rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"⌃⌥⇧⌘"]].location == NSNotFound) return;
    pick.keys = keys;
    item.title = [item.title substringToIndex:gap.location];
}

static CGFloat menu_text_width(NSString *text) {
    return ceil([text sizeWithAttributes:@{ NSFontAttributeName : [NSFont menuFontOfSize:0] }].width);
}

// How much further in the titles beside images start than those without. AppKit goes by the ink of a symbol and not by
// the size of its image, so it is asked, with a menu of nothing else.
static CGFloat image_column(NSMenu *menu) {
    NSMenu *images = [[NSMenu alloc] init], *none = [[NSMenu alloc] init];
    [none addItemWithTitle:@"M" action:nil keyEquivalent:@""];
    for (NSMenuItem *item in menu.itemArray) {
        if (!item.image) continue;
        NSMenuItem *one = [images addItemWithTitle:@"M" action:nil keyEquivalent:@""];
        one.image = item.image;
        show_menu_image(one, UI_ANSWER_POPUP);
    }
    return images.numberOfItems ? images.size.width - none.size.width : 0;
}

// Between the longest title and the longest shortcut.
static const CGFloat kShortcutGap = 23.0;

// An NSMenuItem has one key, and AppKit gives those a column of their own. In a menu with a longer shortcut all of them
// are therefore part of the titles, behind a tab, so that they end at the same place in each row. Only for menus that open at a
// place: in the menu bar AppKit has to know the keys.
static void align_shortcuts(NSMenu *menu) {
    CGFloat titles = 0, keys = 0;
    bool sequences = false;
    for (NSMenuItem *item in menu.itemArray) {
        UiMenuPick *pick = item.representedObject;
        if ([pick isKindOfClass:[UiMenuPick class]] && pick.keys) sequences = true;
    }
    if (!sequences) return;
    const CGFloat images = image_column(menu);
    for (NSMenuItem *item in menu.itemArray) {
        UiMenuPick *pick = item.representedObject;
        bool ours = [pick isKindOfClass:[UiMenuPick class]];
        titles = MAX(titles, menu_text_width(ours ? pick.title : item.title) + (item.image ? images : 0));
        if (!ours) continue;
        if (!pick.keys && (pick.keys = shortcut_text(item))) {
            item.accessibilityLabel = spoken_title([NSString stringWithFormat:@"%@  %@", pick.title, pick.keys]);
        }
        if (pick.keys) keys = MAX(keys, menu_text_width(pick.keys));
    }
    for (NSMenuItem *item in menu.itemArray) {
        UiMenuPick *pick = item.representedObject;
        if (![pick isKindOfClass:[UiMenuPick class]] || !pick.keys) continue;
        pick.keys_end = titles + kShortcutGap + keys - (item.image ? images : 0);
        item.keyEquivalent = @"";
        paint_menu_item(item, pick, false);
    }
}

static NSMenu *read_menu(Wire *w, NSString *title, uint64_t host, uint32_t kind, uint32_t token) {
    // Every menu in a menu is a call, also in AppKit, and the bytes may come from an app in a pane.
    static uint32_t depth;
    if (depth >= MENUS_DEEP) { w->bad = true; return nil; }
    depth++;
    NSMenu *menu = [[NSMenu alloc] initWithTitle:title];
    menu.delegate = menu_target();
    while (!w->bad && w->at < w->end) {
        uint32_t tag = wire_number(w, 1);
        if (tag == 4) break;
        if (tag == 1) {
            uint32_t flags = wire_number(w, 1), number = wire_number(w, 4);
            NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:wire_text(w, 2) action:@selector(choose:) keyEquivalent:@""];
            UiMenuPick *pick = [[UiMenuPick alloc] init];
            pick.host = host; pick.kind = kind; pick.token = token; pick.number = number;
            pick.enabled = (flags & 1) != 0; pick.destructive = (flags & 16) != 0;
            pick.app_wide = (flags & 32) != 0;
            NSString *spoken = spoken_title(item.title);
            if (spoken) item.accessibilityLabel = spoken;
            item.target = menu_target();
            item.tag = number;
            item.state = (flags & 2) ? NSControlStateValueOn : NSControlStateValueOff;
            if (flags & 4) {
                // The app says itself which key it is on this keyboard.
                item.allowsAutomaticKeyEquivalentLocalization = NO;
                item.keyEquivalent = menu_key(wire_number(w, 4));
                uint32_t mods = wire_number(w, 2);
                item.keyEquivalentModifierMask = ((mods & 1) ? NSEventModifierFlagShift : 0) | ((mods & 2) ? NSEventModifierFlagOption : 0)
                    | ((mods & 4) ? NSEventModifierFlagControl : 0) | ((mods & 8) ? NSEventModifierFlagCommand : 0);
            }
            if (flags & 8) pick.symbol = wire_text(w, 2);
            if (flags & 64) pick.tint = wire_color(w);
            if (flags & 128) pick.under = wire_color(w);
            item.representedObject = pick;
            if (kind == UI_ANSWER_POPUP) take_key_sequence(item, pick);
            paint_menu_item(item, pick, false);
            show_menu_image(item, kind);
            [menu addItem:item];
        } else if (tag == 2) {
            [menu addItem:[NSMenuItem separatorItem]];
        } else if (tag == 3) {
            NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:wire_text(w, 2) action:nil keyEquivalent:@""];
            item.image = menu_symbol(wire_text(w, 2), nil, nil);
            show_menu_image(item, kind);
            bool names_app = kind == UI_ANSWER_BAR && window_host(host) == host && title.length == 0 && menu.numberOfItems == 0;
            if (names_app) g_declared_name = item.title;
            item.submenu = read_menu(w, item.title, host, kind, token);
            [menu addItem:item];
        } else if (tag == 8) {
            uint32_t flags = wire_number(w, 1), number = wire_number(w, 4);
            NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:wire_text(w, 2) action:nil keyEquivalent:@""];
            UiMenuPick *pick = [[UiMenuPick alloc] init];
            pick.host = host; pick.kind = kind; pick.token = token; pick.number = number;
            pick.enabled = true; pick.later = number != 0u;
            pick.symbol = wire_text(w, 2);
            if (flags & 64) pick.tint = wire_color(w);
            if (flags & 128) pick.under = wire_color(w);
            item.representedObject = pick;
            paint_menu_item(item, pick, false);
            show_menu_image(item, kind);
            item.submenu = read_menu(w, item.title, host, kind, token);
            [menu addItem:item];
        } else if (tag == 7) {
            NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:wire_text(w, 2) action:nil keyEquivalent:@""];
            item.submenu = read_menu(w, item.title, host, kind, token);
            item.submenu.presentationStyle = NSMenuPresentationStylePalette;
            // The app says what is checked, and macOS would otherwise check only one.
            item.submenu.selectionMode = NSMenuSelectionModeSelectAny;
            [menu addItem:item];
        } else if (tag == 5) {
            [menu addItem:[NSMenuItem sectionHeaderWithTitle:wire_text(w, 2)]];
        } else if (tag == 6) {
            NSMenuItem *item = standard_item(wire_number(w, 1));
            // Only the menu bar shows shortcuts, as with AppKit's own context menus.
            if (kind == UI_ANSWER_POPUP) item.keyEquivalent = @"";
            if (item) [menu addItem:item]; else w->bad = true;
        } else w->bad = true;
    }
    depth--;
    if (kind == UI_ANSWER_POPUP) align_shortcuts(menu);
    return menu;
}

static NSMenu *menu_from_wire(NSData *data, uint64_t host, uint32_t kind, uint32_t token) {
    Wire w = { .at = data.bytes, .end = (const uint8_t *)data.bytes + data.length };
    if (wire_number(&w, 1) != 2) return nil;  // MENU_WIRE_VERSION
    NSMenu *menu = read_menu(&w, @"", host, kind, token);
    return w.bad ? nil : menu;
}

static NSMenuItem *find_item(NSMenu *menu, uint32_t number) {
    for (NSMenuItem *item in menu.itemArray) {
        UiMenuPick *pick = item.representedObject;
        if ([pick isKindOfClass:[UiMenuPick class]] && pick.number == number) return item;
        NSMenuItem *inside = item.submenu ? find_item(item.submenu, number) : nil;
        if (inside) return inside;
    }
    return nil;
}

// ---- Errands: sheets and the menu bar, for the start of the next poll

@interface UiErrand : NSObject
@property uint64_t sheet;  // The window that a dialog opens on, or 0 for the menu bar.
@property (copy) void (^run)(void);
@end
@implementation UiErrand
@end

static NSMutableArray<UiErrand *> *g_errands;
// Windows with a dialog that has not answered, and who asked: the window's app or the one in a pane.
static NSMutableDictionary<NSNumber *, NSNumber *> *g_sheets;
static void (^g_open_popup)(void);
static void (^g_open_alone)(void);
static struct { NSStatusItem *item; NSMenu *menu; } g_item;  // The app's own in the menu bar (app_mac.inc).
static bool g_stands_alone;  // An alert without a window is open.

static void add_errand(uint64_t sheet, void (^run)(void)) {
    if (!g_errands) g_errands = [NSMutableArray array];
    UiErrand *errand = [[UiErrand alloc] init];
    errand.sheet = sheet;
    errand.run = run;
    [g_errands addObject:errand];
}

// A window shows one sheet at a time. AppKit drops a file panel asked for under another sheet.
static bool sheet_must_wait(uint64_t host) {
    NSWindow *window = host ? host_window(host) : nil;
    return window && (window.attachedSheet || g_sheets[@(host)]);
}

static void sheet_opens(uint64_t host) {
    static id watcher;
    // The answer comes before the sheet is gone, so the next dialog waits for this.
    if (!watcher) watcher = [NSNotificationCenter.defaultCenter addObserverForName:NSWindowDidEndSheetNotification object:nil queue:nil
        usingBlock:^(NSNotification *n) { (void)n; if (g_errands.count) post_wakeup_event(); }];
    if (!g_sheets) g_sheets = [NSMutableDictionary dictionary];
    g_sheets[@(window_host(host))] = @(host);
}

static void sheet_ends(uint64_t host) {
    // The pane may be gone by now, and nobody knows its window any more.
    [g_sheets removeObjectsForKeys:[g_sheets allKeysForObject:@(host)]];
}

static void sheet_answers(uint64_t host, uint32_t id, uint32_t token) {
    sheet_ends(host);
    push_answer(host, UI_ANSWER_DIALOG, id, token);
}

// Runs what `ask` left behind. An open menu keeps it waiting, and an open sheet the next one.
static void run_host_errands(void) {
    for (NSUInteger i = 0; i < g_errands.count && !g_appkit.busy;) {
        @autoreleasepool {
            UiErrand *errand = g_errands[i];
            if (sheet_must_wait(errand.sheet)) { i++; continue; }
            [g_errands removeObjectAtIndex:i];
            errand.run();
        }
    }
}

// Opens the menu or the alert that is waiting and returns once it is closed. Only for AppKit's stack.
static void run_popup(void) {
    void (^open)(void) = g_open_popup;
    void (^alone)(void) = g_open_alone;
    g_open_popup = g_open_alone = nil;
    if (open) open();
    if (alone) alone();
}

static uint64_t g_zoom_host;
static SEL g_zoom_how;

// The app asks for it in its own turn. The next poll zooms, on AppKit's stack, from which the app gets its time back.
static void zoom_later(uint64_t host, SEL how) {
    g_zoom_host = host;
    g_zoom_how = how;
}

static void run_zoom(void) {
    uint64_t host = g_zoom_host;
    g_zoom_host = 0uLL;
    NSWindow *win = host != 0uLL ? host_window(host) : nil;
    if (win) [NSApp sendAction:g_zoom_how to:win from:nil];
}

// The pointer moved while the menu had it.
static void push_pointer(uint64_t host) {
    BORROW_SHELL(s, window_host(host));
    if (!s || !s->metal_view) return;
    panes_let_go(s);
    NSPoint screen = NSEvent.mouseLocation;
    NSPoint pt = [s->metal_view convertPoint:s->window.mouseLocationOutsideOfEventStream fromView:nil];
    bool over = NSPointInRect(pt, s->metal_view.bounds) && [NSWindow windowNumberAtPoint:screen belowWindowWithWindowNumber:0] == s->window.windowNumber;
    double scale = s->ui_scale > 0.0f ? 16.0 / (double)s->ui_scale : 16.0;
    uint32_t mods = (NSEvent.pressedMouseButtons & 1u) ? 0u : UI_MOVE_FREE;
    inbox_push(s, (HostEvent){ .kind = 3u, .mods = mods, .a = over ? (int32_t)lround(pt.x * scale) : -16, .b = over ? (int32_t)lround(pt.y * scale) : -16, .t_ns = shell_now_ns(s) });
}

// What an app sent for a menu that waits to open.
static NSMutableArray<void (^)(void)> *g_fills;

// Puts items into the open menu, in place of those of a submenu or of all.
static void put_items(uint32_t number, NSData *wire) {
    NSMenu *menu = number ? find_item(g_popup.menu, number).submenu : g_popup.menu;
    NSMenu *from = menu ? menu_from_wire(wire, g_popup.host, UI_ANSWER_POPUP, g_popup.token) : nil;
    if (!from) return;
    [menu removeAllItems];
    for (NSMenuItem *item in from.itemArray.copy) {
        [from removeItem:item];
        [menu addItem:item];
    }
    light_menu(menu, menu.highlightedItem);
}

static uint64_t fill_popup(uint64_t host, uint32_t token, NSData *bytes) {
    if (!g_popup.wanted || g_popup.host != host || g_popup.token != token || bytes.length < 5u) return 0;
    uint32_t number;
    memcpy(&number, bytes.bytes, 4);
    NSData *wire = [bytes subdataWithRange:NSMakeRange(4, bytes.length - 4)];
    if (!g_popup.menu) {
        if (!g_fills) g_fills = [NSMutableArray array];
        [g_fills addObject:^{ put_items(NSSwapLittleIntToHost(number), wire); }];
        return 1;
    }
    // The menu tracks on AppKit's stack, and changes there too.
    CFRunLoopPerformBlock(CFRunLoopGetMain(), kCFRunLoopCommonModes, ^{
        if (g_popup.menu && g_popup.token == token && g_popup.host == host) put_items(NSSwapLittleIntToHost(number), wire);
    });
    CFRunLoopWakeUp(CFRunLoopGetMain());
    return 1;
}

// A pop-up button's menu lies over it with the titles of both on one line. Its checked item has the column for that.
static const CGFloat kPopUpTitleInset = 18.5;
// Where titles start in a menu without a check mark, and how far from the image before them. From NSMenu.size.
static const CGFloat kTitleInset = 16.5, kImageGap = 6.0;

// AppKit takes the place of a menu for that of its first row, which begins this far under the top of the menu.
static const CGFloat kMenuInset = 5;

// Where the first row of a pull-down menu goes whose top belongs at `under`. AppKit would push a menu without room under
// its button up over it. An NSPopUpButton puts it on top of the button, which begins `back` over `under`.
static CGFloat pull_down_y(NSView *view, NSPoint under, CGFloat back, CGFloat height) {
    NSPoint at = [view.window convertPointToScreen:[view convertPoint:under toView:nil]];
    NSScreen *screen = view.window.screen;
    for (NSScreen *s in NSScreen.screens) if (NSPointInRect(at, s.frame)) { screen = s; break; }
    NSRect room = screen.visibleFrame;
    bool fits = at.y - height >= NSMinY(room), fits_over = at.y + back + height <= NSMaxY(room);
    return (!fits && fits_over ? under.y - back - height : under.y) + kMenuInset;
}

static void open_popup(uint64_t host, uint32_t token, uint32_t style, NSRect at, NSData *wire) {
    NSView *view = nil;
    CGFloat scale = 1;
    {
        BORROW_SHELL(s, window_host(host));
        if (s) { view = s->metal_view; scale = s->ui_scale > 0.0f ? s->ui_scale : 1.0f; }
    }
    NSMenu *menu = view ? menu_from_wire(wire, host, UI_ANSWER_POPUP, token) : nil;
    if (menu) {
        menu.appearance = view.effectiveAppearance;
        NSPoint point = NSMakePoint(at.origin.x * scale, at.origin.y * scale);
        NSMenuItem *over = nil;
        g_popup.menu = menu;
        for (void (^fill)(void) in g_fills) fill();
        [g_fills removeAllObjects];
        if (style == 1) point.y = pull_down_y(view, point, at.size.height * scale, menu.size.height);
        if (style == 2) {
            for (NSMenuItem *item in menu.itemArray) if (item.state == NSControlStateValueOn) { over = item; break; }
            if (!over) over = menu.itemArray.firstObject;
            menu.minimumWidth = at.size.width * scale + 13;
            CGFloat row = 22;
            if (@available(macOS 26.0, *)) row = 24;
            point.x -= kPopUpTitleInset;
            point.y += (at.size.height * scale - row) / 2;
        }
        if ((style & 0xffu) == 3u) {
            over = find_item(menu, style >> 8);
            CGFloat row = 22;
            if (@available(macOS 26.0, *)) row = 24;
            point.x -= kTitleInset + (over.image ? over.image.size.width + kImageGap : 0);
            point.y += (at.size.height * scale - row) / 2;
        }
        (void)[menu popUpMenuPositioningItem:over atLocation:point inView:view];
        g_popup.menu = nil;
    }
    g_popup.wanted = false;
    [g_fills removeAllObjects];
    [NSObject cancelPreviousPerformRequestsWithTarget:menu_target()];
    if (!g_popup.answered) push_answer(host, UI_ANSWER_POPUP, 0, token);
    push_pointer(host);
}

static bool popup_menu_for(uint64_t host, uint64_t token, uint64_t style, float x, float y, float w, float h, const uint8_t *bytes, uint64_t len) {
    {
        BORROW_SHELL(s, window_host(host));
        if (!s || s->headless || !s->window || !bytes || ![NSThread isMainThread] || g_popup.wanted || loop_is_shared()) return 0;
    }
    watch_menu_tracking();
    NSData *wire = [NSData dataWithBytes:bytes length:len];
    g_popup = (typeof(g_popup)){ .host = host, .token = (uint32_t)token, .wanted = true };
    g_open_popup = ^{ open_popup(host, (uint32_t)token, (uint32_t)style, NSMakeRect(x, y, w, h), wire); };
    return 1;
}

uint64_t blood_ui_popup_menu(uint64_t host, uint64_t token, uint64_t style, float x, float y, float w, float h, const uint8_t *bytes, uint64_t len) {
    {
        BORROW_SHELL(s, host);
        if (s && s->in_pane && bytes && len <= PANE_BYTES - 4u * sizeof(float)) {
            NSMutableData *all = [NSMutableData dataWithBytes:(float[]){ x, y, w, h } length:4u * sizeof(float)];
            [all appendBytes:bytes length:(NSUInteger)len];
            return guest_say((PaneSays){ .kind = PANE_POPUP, .a = (int64_t)token, .b = (int64_t)style }, all.bytes, all.length);
        }
    }
    return popup_menu_for(host, token, style, x, y, w, h, bytes, len);
}

uint64_t blood_ui_pick_menu_item(uint64_t host, uint64_t number) {
    if (![NSThread isMainThread] || !g_popup.menu || window_host(g_popup.host) != host) return 0;
    NSMenuItem *item = number ? find_item(g_popup.menu, (uint32_t)number) : nil;
    if (is_later(item.representedObject)) {
        [menu_target() askLater:item.representedObject];
        return 1;
    }
    if (item) [item.menu performActionForItemAtIndex:[item.menu indexOfItem:item]];
    [g_popup.menu cancelTracking];
    return 1;
}

// Closes a menu that is still open, so the window under it can go. An alert that stands alone goes with it.
static void end_menu_tracking(void) {
#if defined(__arm64__)
    if (g_appkit.running || !g_appkit.busy) return;
    if (g_resizing_host != 0uLL) {
        // Letting go of the edge ends a resize.
        NSWindow *window = host_window(g_resizing_host);
        NSEvent *up = [NSEvent mouseEventWithType:NSEventTypeLeftMouseUp location:window.mouseLocationOutsideOfEventStream modifierFlags:0
            timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber context:nil eventNumber:0 clickCount:1 pressure:0];
        if (up) [NSApp postEvent:up atStart:YES];
    }
    if (g_stands_alone) {
        [NSApp stopModalWithCode:NSModalResponseCancel];
        // The modal loop looks at that only after an event.
        post_wakeup_event_now();
    }
    [g_popup.menu cancelTrackingWithoutAnimation];
    [NSApp.mainMenu cancelTrackingWithoutAnimation];
    [g_item.menu cancelTrackingWithoutAnimation];
    for (int i = 0; i < 200 && g_appkit.busy; i++) run_appkit_pump(10, ^{});
#endif
}

// ---- The menu bar

// The items whose keys belong to the text that Metal draws. The app's own items beside them do not.
static bool is_editing_item(NSMenuItem *item) {
    SEL a = item.action;
    return a == @selector(undo:) || a == @selector(redo:) || a == @selector(cut:) || a == @selector(copy:)
        || a == @selector(paste:) || a == @selector(selectAll:);
}

static void install_bar(NSMenu *bar) {
    g_edit_menu = nil;
    g_close_menu_item = nil;
    NSMenu *windows = nil, *services = nil, *help = nil;
    for (NSMenuItem *top in bar.itemArray) {
        if ([top.submenu.title isEqualToString:@"Help"]) help = top.submenu;
        for (NSMenuItem *item in top.submenu.itemArray) {
            if (item.action == @selector(copy:)) g_edit_menu = top.submenu;
            if (item.action == @selector(performClose:)) g_close_menu_item = item;
            if (item.action == @selector(performMiniaturize:)) windows = top.submenu;
            if (item.submenu && item.tag == kServicesTag) services = item.submenu;
        }
    }
    g_close_menu_tabbed = false;
    g_close_menu_desired = false;
    NSApp.mainMenu = bar;
    if (windows) NSApp.windowsMenu = windows;
    if (services) NSApp.servicesMenu = services;
    // Its search finds the items of all menus.
    if (help) NSApp.helpMenu = help;
}

// ---- Alerts and file panels

// The files that a person chose, by window and then by question: every window counts its questions from one.
static NSMutableDictionary<NSNumber *, NSMutableDictionary<NSNumber *, NSData *> *> *g_answers;

static void keep_answer(uint64_t host, uint32_t token, NSData *paths) {
    if (give_pane(host, token, paths)) return;
    BORROW_SHELL(s, host);
    if (!s) return;
    if (!g_answers) g_answers = [NSMutableDictionary dictionary];
    if (!g_answers[@(host)]) g_answers[@(host)] = [NSMutableDictionary dictionary];
    g_answers[@(host)][@(token)] = paths;
}

static void forget_answers(uint64_t host) { [g_answers removeObjectForKey:@(host)]; }

#ifdef UI_METAL_TEST
// The menu that would open, which stays unseen.
NSMenu *ui_shell_test_popup(uint64_t host, uint32_t token, NSData *wire) {
    g_popup = (typeof(g_popup)){ .menu = menu_from_wire(wire, host, UI_ANSWER_POPUP, token), .host = host, .token = token, .wanted = true };
    return g_popup.menu;
}
void ui_shell_test_answer(uint64_t host, uint32_t token, NSData *paths) { keep_answer(host, token, paths); }
#endif

// Return presses the first button that destroys nothing. AppKit has none when the first one does. A button has one key, so
// Escape gets a button of its own, which nobody sees, for a cancel button that has Return.
static void set_default_button(NSAlert *alert) {
    for (NSButton *button in alert.buttons) {
        if (button.hasDestructiveAction) continue;
        bool cancels = [button.keyEquivalent isEqualToString:@"\033"];
        button.keyEquivalent = @"\r";
        if (!cancels) return;
        NSButton *escape = [NSButton buttonWithTitle:@"" target:button action:@selector(performClick:)];
        escape.frame = NSZeroRect;
        escape.bordered = NO;
        escape.refusesFirstResponder = YES;
        escape.accessibilityElement = NO;
        escape.keyEquivalent = @"\033";
        [alert.window.contentView addSubview:escape];
        return;
    }
}

// `alone` leaves the cancel buttons out and gets the number of the button that answers without anybody, or 0. The tag
// of a button is its number. NULL when the bytes are wrong.
static NSAlert *read_alert(NSData *wire, uint32_t *alone) {
    Wire w = { .at = wire.bytes, .end = (const uint8_t *)wire.bytes + wire.length };
    NSAlert *alert = [[NSAlert alloc] init];
    uint32_t number = 0u;
    alert.alertStyle = wire_number(&w, 1) ? NSAlertStyleCritical : NSAlertStyleWarning;
    alert.messageText = wire_text(&w, 4);
    alert.informativeText = wire_text(&w, 4);
    while (!w.bad && w.at < w.end) {
        uint32_t role = wire_number(&w, 1);
        NSString *title = wire_text(&w, 4);
        if (role == 8u) {
            alert.showsSuppressionButton = YES;
            alert.suppressionButton.title = title;
            continue;
        }
        number++;
        if (alone && (role & 4u)) *alone = number;
        if (alone && (role & 3u) == 1u) continue;
        NSButton *button = [alert addButtonWithTitle:title];
        button.tag = NSAlertFirstButtonReturn + number - 1;
        if ((role & 3u) == 1u) button.keyEquivalent = @"\033";
        button.hasDestructiveAction = (role & 3u) == 2u;
    }
    set_default_button(alert);
    return w.bad ? nil : alert;
}

static uint32_t alert_choice(NSAlert *alert, NSModalResponse code) {
    if (code < NSAlertFirstButtonReturn) return 0u;
    uint32_t ticked = alert.showsSuppressionButton && alert.suppressionButton.state == NSControlStateValueOn ? UI_ALERT_TICKED : 0u;
    return (uint32_t)(code - NSAlertFirstButtonReturn + 1) | ticked;
}

// The app has no window that it could slide out of. Its loop goes on beside the alert, as beside a menu.
static void open_alone(uint64_t app, uint32_t token, NSAlert *alert) {
    if (getenv("MISO_BACKGROUND")) { push_answer(app, UI_ANSWER_DIALOG, 0u, token); return; }
    g_open_alone = ^{
        [NSApp activate];
        share_loop();
        g_stands_alone = true;
        NSModalResponse code = [alert runModal];
        g_stands_alone = false;
        unshare_loop();
        push_answer(app, UI_ANSWER_DIALOG, alert_choice(alert, code), token);
    };
}

static void open_alert(uint64_t host, uint32_t token, NSData *wire) {
    NSAlert *alert = read_alert(wire, NULL);
    NSWindow *window = host_window(host);
    if (alert && host == g_app_host) { open_alone(host, token, alert); return; }
    if (!alert || !window) { push_answer(host, UI_ANSWER_DIALOG, 0, token); return; }
    alert.window.appearance = window.effectiveAppearance;
    sheet_opens(host);
    [alert beginSheetModalForWindow:window completionHandler:^(NSModalResponse code) {
        sheet_answers(host, alert_choice(alert, code), token);
    }];
}

// Each path after its length.
static NSData *paths_wire(NSArray<NSString *> *paths) {
    NSMutableData *out = [NSMutableData data];
    for (NSString *each in paths) {
        NSData *path = [each dataUsingEncoding:NSUTF8StringEncoding];
        uint32_t n = NSSwapHostIntToLittle((uint32_t)path.length);
        [out appendBytes:&n length:4];
        [out appendData:path];
    }
    return out;
}

static void open_files(uint64_t host, uint32_t token, NSData *wire) {
    Wire w = { .at = wire.bytes, .end = (const uint8_t *)wire.bytes + wire.length };
    uint32_t flags = wire_number(&w, 1);
    NSString *message = wire_text(&w, 4), *prompt = wire_text(&w, 4), *directory = wire_text(&w, 4), *name = wire_text(&w, 4);
    NSMutableArray<UTType *> *types = [NSMutableArray array];
    while (!w.bad && w.at < w.end) {
        UTType *type = [UTType typeWithFilenameExtension:wire_text(&w, 4)];
        if (type) [types addObject:type];
    }
    NSWindow *window = host_window(host);
    if (w.bad || !window) { push_answer(host, UI_ANSWER_DIALOG, 0, token); return; }
    NSSavePanel *panel = (flags & 1) ? [NSSavePanel savePanel] : [NSOpenPanel openPanel];
    if (!(flags & 1)) {
        NSOpenPanel *open = (NSOpenPanel *)panel;
        open.canChooseFiles = (flags & 2) != 0;
        open.canChooseDirectories = (flags & 4) != 0;
        open.allowsMultipleSelection = (flags & 8) != 0;
    }
    if (message.length) panel.message = message;
    if (prompt.length) panel.prompt = prompt;
    if (directory.length) panel.directoryURL = [NSURL fileURLWithPath:directory isDirectory:YES];
    if (name.length) panel.nameFieldStringValue = name;
    if (types.count) panel.allowedContentTypes = types;
    panel.appearance = window.effectiveAppearance;
    sheet_opens(host);
    [panel beginSheetModalForWindow:window completionHandler:^(NSModalResponse code) {
        if (code == NSModalResponseOK) {
            NSArray<NSURL *> *urls = [panel isKindOfClass:[NSOpenPanel class]] ? ((NSOpenPanel *)panel).URLs : panel.URL ? @[ panel.URL ] : @[];
            keep_answer(host, token, paths_wire([urls valueForKey:@"path"]));
        }
        sheet_answers(host, code == NSModalResponseOK, token);
    }];
}

// photos_mac.inc
static void open_photos(uint64_t host, uint32_t token, NSData *wire);

static bool ask_for(uint64_t host, uint64_t kind, uint64_t token, const uint8_t *bytes, uint64_t len) {
    {
        BORROW_SHELL(s, window_host(host));
        if (!s || s->headless || !(s->window || s->is_app) || !bytes || ![NSThread isMainThread]) return 0;
    }
    if (kind == UI_ASK_SHEET) {
        BORROW_SHELL(s, host);
        if (!s || len != 1u) return 0;
        s->draws_sheet = bytes[0] != 0u;
        return 1;
    }
    if (kind == UI_ASK_FILL) return fill_popup(host, (uint32_t)token, [NSData dataWithBytes:bytes length:len]) != 0;
    watch_menu_tracking();
    NSData *wire = [NSData dataWithBytes:bytes length:len];
    add_errand(kind == UI_ASK_BAR ? 0 : window_host(host), ^{
        if (kind == UI_ASK_BAR) set_menu_bar(host, (uint32_t)token, wire);
        else if (kind == UI_ASK_ALERT) open_alert(host, (uint32_t)token, wire);
        else if (kind == UI_ASK_FILES) open_files(host, (uint32_t)token, wire);
        else if (kind == UI_ASK_PHOTOS) open_photos(host, (uint32_t)token, wire);
    });
    return 1;
}

#include "notifications_mac.inc"

uint64_t blood_ui_ask(uint64_t host, uint64_t kind, uint64_t token, const uint8_t *bytes, uint64_t len) {
    if (kind >= NOTICE_SHOW && kind <= NOTICE_SENT) return notice_request(host, kind, token, bytes, len);
    {
        BORROW_SHELL(s, host);
        if (kind == UI_ASK_BEEP) {
            if (!s || s->headless) return 0;
            NSBeep();
            return 1;
        }
        if (s && s->in_pane && bytes && kind == UI_ASK_ALERT && guest_is_lost()) {
            NSData *wire = [NSData dataWithBytes:bytes length:len];
            add_errand(0, ^{ guest_asks_alone(host, (uint32_t)token, wire); });
            return 1;
        }
        if (s && s->in_pane && bytes) return guest_say((PaneSays){ .kind = PANE_ASK, .a = (int64_t)kind, .b = (int64_t)token }, bytes, (size_t)len);
    }
    return ask_for(host, kind, token, bytes, len);
}

uint64_t blood_ui_answers(uint64_t host, uint64_t token, uint8_t *out, uint64_t cap) {
    NSData *paths = g_answers[@(host)][@((uint32_t)token)];
    if (paths && cap >= paths.length) {
        memcpy(out, paths.bytes, paths.length);
        [g_answers[@(host)] removeObjectForKey:@((uint32_t)token)];
    }
    return paths.length;
}
