// The menu bar while an app in a pane has the keyboard. Included by shell_mac.m, after panes_mac.inc.
//
// It has the menu of Miso Blocks, then those of the app, then the other menus of Miso Blocks. An app keeps its
// Settings and About in a menu with its own name, as Miso Blocks' is the one that hides and quits. Menus with the
// same title are one menu.

// The bar that the window's app set. Without one it is the standard bar of build_native_menus.
static struct { uint64_t host; uint32_t token; NSData *wire; } g_own_bar;
// What the menu bar shows. `pane` is 0 when it has only the menus of the window's app.
static struct { uint64_t pane, host; uint32_t pane_token, token; bool set, asked; } g_bar;
// The shortcuts that no pane gets while the menu bar shows.
static NSSet<NSString *> *g_own_chords;

static Pane *pane_of_event(uint32_t mods) {
    for (uint32_t i = 0; i < PANES_MAX; i++) if (g_panes[i] && (g_panes[i]->handle & 0xFFFFFFuLL) == mods >> 8) return g_panes[i];
    return NULL;
}

// A chosen item takes its turn among the keys that were typed before it.
static bool pane_chose(uint64_t pane, uint32_t id, uint32_t token) {
    if (!(pane & PANE_HANDLE)) return false;
    Pane *p = pane_of(pane);
    if (!p) return true;
    {
        BORROW_SHELL(s, p->shell);
        if (s) (void)inbox_push(s, (HostEvent){ .kind = UI_INBOX_EV_MENU, .mods = UI_ANSWER_BAR | (uint32_t)(pane & 0xFFFFFFuLL) << 8, .a = (int32_t)id, .b = (int32_t)token, .t_ns = shell_now_ns(s) });
    }
    post_wakeup_event();
    return true;
}

static bool pane_took_choice(const HostEvent *ev) {
    if (ev->kind != UI_INBOX_EV_MENU || ev->mods >> 8 == 0u) return false;
    HostEvent own = *ev;
    own.mods &= 0xFFu;
    (void)pane_event(pane_of_event(ev->mods), own, NULL, 0);
    return true;
}

// The pane that the menu bar belongs to, or NULL.
static Pane *bar_pane(void) {
    NSWindow *key = NSApp.keyWindow;
    uint64_t host = 0uLL;
    if (key) {
        MacShell *s __attribute__((cleanup(shell_borrow_cleanup))) = borrow_shell_for_nswindow(key.sheetParent ?: key, &host);
        if (s && !s->is_panel) {
            Pane *p = s->panes ? pane_of(s->panes->focused) : NULL;
            return p && !p->over && p->bar ? p : NULL;
        }
    }
    // While another app is in front, the bar stays what it was.
    Pane *last = NULL;
    for (uint32_t i = 0; i < PANES_MAX; i++) {
        Pane *p = g_panes[i];
        if (!p || p->over || !p->bar) continue;
        BORROW_SHELL(s, p->shell);
        if (s && s->panes && s->panes->focused == p->handle && (!last || p->handle == g_bar.pane)) last = p;
    }
    return last;
}

static NSString *chord_of(NSMenuItem *item) {
    NSString *key = item.keyEquivalent;
    if (key.length == 0) return nil;
    NSEventModifierFlags mods = item.keyEquivalentModifierMask;
    if (![key.lowercaseString isEqualToString:key]) mods |= NSEventModifierFlagShift;
    mods &= NSEventModifierFlagShift | NSEventModifierFlagControl | NSEventModifierFlagOption | NSEventModifierFlagCommand;
    return [NSString stringWithFormat:@"%lu %@", (unsigned long)mods, key.lowercaseString];
}

static bool is_chord(NSMenuItem *item, const char *key) {
    return [chord_of(item) isEqualToString:[NSString stringWithFormat:@"%lu %s", (unsigned long)NSEventModifierFlagCommand, key]];
}

static void each_item(NSMenu *menu, void (^see)(NSMenuItem *)) {
    for (NSMenuItem *item in [menu.itemArray copy]) {
        if (item.submenu) each_item(item.submenu, see);
        else see(item);
    }
}

// No line at an end of the menu, and no two in a row.
static void tidy_lines(NSMenu *menu) {
    bool line = true;
    for (NSMenuItem *item in [menu.itemArray copy]) {
        if (item.separatorItem && line) [menu removeItem:item];
        else line = item.separatorItem;
    }
    if (menu.itemArray.lastObject.separatorItem) [menu removeItemAtIndex:menu.numberOfItems - 1];
}

static NSMenuItem *menu_titled(NSMenu *bar, NSString *title) {
    for (NSMenuItem *top in bar.itemArray) if ([top.submenu.title isEqualToString:title]) return top;
    return nil;
}

static void move_items(NSMenu *from, NSMenu *to, NSInteger at) {
    for (NSMenuItem *item in [from.itemArray copy]) {
        [from removeItem:item];
        [to insertItem:item atIndex:at++];
    }
}

@interface UiPaneItems : NSObject
@end
@implementation UiPaneItems
// Closing the window of an app closes its pane. Miso Blocks' own window stays.
- (void)closePane:(NSMenuItem *)item { (void)blood_mac_pane_ask_close([item.representedObject unsignedLongLongValue]); }
- (void)aboutPane:(NSMenuItem *)item {
    Pane *p = pane_of([item.representedObject unsignedLongLongValue]);
    if (!p) return;
    char path[PROC_PIDPATHINFO_MAXSIZE] = { 0 };
    NSMutableDictionary *about = [@{ NSAboutPanelOptionApplicationName : item.menu.title, NSAboutPanelOptionApplicationVersion : @"",
        NSAboutPanelOptionVersion : @"", NSAboutPanelOptionCredits : [[NSAttributedString alloc] init], @"Copyright" : @"" } mutableCopy];
    if (!p->over && proc_pidpath(p->pid, path, sizeof path) > 0) {
        NSString *file = @(path);
        NSRange app = [file rangeOfString:@".app/Contents/MacOS/"];
        if (app.length) {
            file = [file substringToIndex:app.location + strlen(".app")];
            NSString *version = [[NSBundle bundleWithPath:file] objectForInfoDictionaryKey:@"CFBundleShortVersionString"];
            if (version) about[NSAboutPanelOptionApplicationVersion] = version;
        }
        about[NSAboutPanelOptionApplicationIcon] = [NSWorkspace.sharedWorkspace iconForFile:file];
    }
    [NSApp orderFrontStandardAboutPanelWithOptions:about];
}
@end

static UiPaneItems *pane_items(void) {
    static UiPaneItems *target;
    if (!target) target = [[UiPaneItems alloc] init];
    return target;
}

static void aim_at_pane(NSMenuItem *item, SEL action, uint64_t pane) {
    item.target = pane_items();
    item.action = action;
    item.representedObject = @(pane);
}

// Leaves only what the app itself does, or what macOS does for it and no menu of `own` offers.
static void take_out_standard(NSMenu *menu, NSMenu *own, uint64_t pane) {
    static NSSet<NSString *> *of_window;
    if (!of_window) of_window = [NSSet setWithArray:@[ @"hide:", @"hideOtherApplications:", @"unhideAllApplications:", @"cmdQuit:",
        @"performMiniaturize:", @"performZoom:", @"arrangeInFront:" ]];
    __block bool fills_screen = false;
    each_item(own, ^(NSMenuItem *item) { fills_screen = fills_screen || item.action == @selector(toggleFullScreen:); });
    for (NSMenuItem *item in [menu.itemArray copy]) {
        NSString *action = item.action ? NSStringFromSelector(item.action) : @"";
        bool gone = [of_window containsObject:action] || item.tag == kServicesTag || (fills_screen && item.action == @selector(toggleFullScreen:));
        if (gone) [menu removeItem:item];
        else if (item.submenu) take_out_standard(item.submenu, own, pane);
        else if (item.action == @selector(performClose:)) aim_at_pane(item, @selector(closePane:), pane);
    }
    tidy_lines(menu);
}

// The application menu of the app, with its name and what is left of it.
static NSMenuItem *menu_of_app(NSMenuItem *first, uint64_t pane) {
    NSMenu *menu = first.submenu;
    for (NSMenuItem *item in [menu.itemArray copy]) {
        // Whatever the app calls it, this is how it quits.
        if (is_chord(item, "q")) [menu removeItem:item];
        if (item.action != @selector(orderFrontStandardAboutPanel:)) continue;
        item.title = [@"About " stringByAppendingString:menu.title];
        aim_at_pane(item, @selector(aboutPane:), pane);
    }
    tidy_lines(menu);
    return menu.numberOfItems ? first : nil;
}

static bool menu_has(NSMenu *menu, SEL action) {
    for (NSMenuItem *item in menu.itemArray) if (item.action == action) return true;
    return false;
}

static NSMenu *bar_with(Pane *p, NSMenu *own) {
    NSMenu *theirs = menu_from_wire(p->bar, p->handle, UI_ANSWER_BAR, p->bar_token);
    if (theirs.numberOfItems == 0 || own.numberOfItems == 0) return own;
    take_out_standard(theirs, own, p->handle);
    NSMenu *bar = [[NSMenu alloc] initWithTitle:@""];
    NSMenuItem *own_first = own.itemArray[0], *first = theirs.itemArray[0];
    [own removeItem:own_first];
    [theirs removeItem:first];
    [bar addItem:own_first];
    first = first.submenu ? menu_of_app(first, p->handle) : nil;
    if (first) [bar addItem:first];

    NSMutableArray<NSString *> *chords = [NSMutableArray array];
    void (^note)(NSMenuItem *) = ^(NSMenuItem *item) { NSString *chord = chord_of(item); if (chord) [chords addObject:chord]; };
    each_item(own_first.submenu, note);
    // An app that copies more than text, as files, has a Copy of its own.
    __block bool edits = false;
    each_item(theirs, ^(NSMenuItem *item) { edits = edits || item.action == @selector(copy:) || is_chord(item, "c"); });
    for (NSMenuItem *top in own.itemArray) {
        // One Edit menu does for both: its commands go to whatever has the keyboard.
        for (NSMenuItem *item in [top.submenu.itemArray copy]) if (edits && is_editing_item(item)) [top.submenu removeItem:item];
        tidy_lines(top.submenu);
        each_item(top.submenu, note);
    }
    NSSet *taken = [NSSet setWithArray:chords];
    void (^yield)(NSMenuItem *) = ^(NSMenuItem *item) { NSString *chord = chord_of(item); if (chord && [taken containsObject:chord]) item.keyEquivalent = @""; };
    if (first) each_item(first.submenu, yield);
    each_item(theirs, yield);

    for (NSMenuItem *top in [theirs.itemArray copy]) {
        [theirs removeItem:top];
        if (!top.submenu.numberOfItems) continue;
        NSMenuItem *same = menu_titled(own, top.submenu.title);
        if (same && menu_has(same.submenu, @selector(performMiniaturize:))) {
            // The windows are Miso's, so its menu for them stays where it is.
            [same.submenu insertItem:[NSMenuItem separatorItem] atIndex:0];
            move_items(top.submenu, same.submenu, 0);
            continue;
        }
        if (same) {
            [own removeItem:same];
            [top.submenu addItem:[NSMenuItem separatorItem]];
            move_items(same.submenu, top.submenu, top.submenu.numberOfItems);
            tidy_lines(top.submenu);
        }
        [bar addItem:top];
    }
    for (NSMenuItem *top in [own.itemArray copy]) {
        [own removeItem:top];
        if (top.submenu.numberOfItems) [bar addItem:top];
    }
    return bar;
}

static NSMenu *own_bar(void) {
    if (g_own_bar.wire) return menu_from_wire(g_own_bar.wire, g_own_bar.host, UI_ANSWER_BAR, g_own_bar.token);
    build_native_menus(g_app_delegate);
    return NSApp.mainMenu;
}

static void show_bar(void) {
    Pane *p = bar_pane();
    uint64_t pane = p ? p->handle : 0uLL;
    uint32_t token = p ? p->bar_token : 0u;
    bool same = g_bar.set && g_bar.pane == pane && g_bar.pane_token == token && g_bar.host == g_own_bar.host && g_bar.token == g_own_bar.token;
    // Nobody set a bar, so the standard one is there already.
    if (same || (!g_bar.set && !p && !g_own_bar.wire)) return;
    NSMenu *own = own_bar();
    if (!own) return;
    NSMenu *bar = p ? bar_with(p, own) : own;
    NSMutableSet *chords = [NSMutableSet set];
    each_item(bar, ^(NSMenuItem *item) {
        UiMenuPick *pick = item.representedObject;
        bool theirs = [pick isKindOfClass:UiMenuPick.class] ? (pick.host & PANE_HANDLE) != 0 : item.target == pane_items();
        NSString *chord = theirs ? nil : chord_of(item);
        if (chord) [chords addObject:chord];
    });
    g_own_chords = p ? chords : nil;
    g_bar.pane = pane;
    g_bar.pane_token = token;
    g_bar.host = g_own_bar.host;
    g_bar.token = g_own_bar.token;
    g_bar.set = true;
    install_bar(bar);
}

// The bar of the window's app has changed.
static void set_menu_bar(uint64_t host, uint32_t token, NSData *wire) {
    if (g_own_bar.wire && host == g_own_bar.host && token == g_own_bar.token) return;
    if (!menu_from_wire(wire, host, UI_ANSWER_BAR, token)) return;
    g_own_bar.host = host;
    g_own_bar.token = token;
    g_own_bar.wire = wire;
    show_bar();
}

// Brings the bar up to date at the start of the next poll, once however much has changed. An open menu stays as it is.
static void panes_bar_stale(void) {
    if (g_bar.asked) return;
    g_bar.asked = true;
    watch_menu_tracking();
    add_errand(0uLL, ^{ g_bar.asked = false; show_bar(); });
    post_wakeup_event();
}

static void pane_set_sheet(Pane *p, const PaneSays *says, const uint8_t *bytes) { if (says->len == 1u) p->sheet = bytes[0] != 0u; }

// Whether a dialog has to be answered before `pick` can be chosen.
static bool bar_waits(UiMenuPick *pick) {
    if (!(pick.host & PANE_HANDLE)) return has_sheet(bar_host(pick));
    Pane *p = pane_of(pick.host);
    return !p || p->sheet || has_sheet(p->shell);
}

// ---- The keys that an app in a pane answers before its menus do

static void pane_set_own_keys(Pane *p, const PaneSays *says, const uint8_t *bytes) {
    if (says->len > sizeof p->own_keys || says->len % sizeof *p->own_keys) return;
    memcpy(p->own_keys, bytes, says->len);
    p->own_key_n = (uint32_t)(says->len / sizeof *p->own_keys);
}

static bool pane_owns_key(const MacShell *s, uint32_t key, uint32_t mods) {
    Pane *p = s->panes ? pane_of(s->panes->focused) : NULL;
    if (!p || p->over) return false;
    bool owns = false;
    for (uint32_t i = 0; i < p->own_key_n; i++) owns = owns || p->own_keys[i] == (key | mods << 24);
    if (!owns) return false;
    NSMenuItem *probe = [[NSMenuItem alloc] initWithTitle:@"" action:nil keyEquivalent:menu_key(key)];
    probe.keyEquivalentModifierMask = ((mods & 2u) ? NSEventModifierFlagShift : 0) | ((mods & 4u) ? NSEventModifierFlagOption : 0)
        | ((mods & 8u) ? NSEventModifierFlagControl : 0) | ((mods & 1u) ? NSEventModifierFlagCommand : 0);
    return ![g_own_chords containsObject:chord_of(probe)];
}
