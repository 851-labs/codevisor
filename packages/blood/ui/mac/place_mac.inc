// Where windows of each kind were: for each set of displays, and whether they filled the screen. It is kept in the
// app's preferences, a list for each window with the newest first. AppKit's own frame autosave knows one frame and no
// full screen, and forgets the large display as soon as the window was moved on the small one.
// Included at the end of shell_mac.m.

// The strip a person can take a window by.
#define PLACE_TITLE_BAR 28.0
#define PLACES_KEY @"WindowPlaces"
#define PLACES_KEPT 8u
// A window that is being moved is kept once it rests, or closes.
#define PLACE_REST_S 0.3

typedef struct {
    NSString *name;
    NSRect    frame;
    NSRect    visible;  // without its menu bar and Dock
} PlaceDisplay;

// A saved frame, made valid for the displays there are now, the main one first. A window that nobody could reach any
// more goes to the middle of that one.
static NSRect place_on_displays(NSRect saved, const PlaceDisplay *displays, size_t count) {
    if (count == 0u) return saved;
    size_t best = 0u;
    CGFloat most = 0.0;
    NSRect visible[16];
    count = MIN(count, sizeof visible / sizeof *visible);
    for (size_t i = 0u; i < count; i++) {
        visible[i] = displays[i].visible;
        NSRect part = NSIntersectionRect(saved, visible[i]);
        CGFloat area = part.size.width * part.size.height;
        if (area > most) { most = area; best = i; }
    }
    NSRect room = visible[best];
    CGFloat top = NSMaxY(saved);
    saved.size.width = MIN(saved.size.width, room.size.width);
    saved.size.height = MIN(saved.size.height, room.size.height);
    saved.origin.y = top - saved.size.height;
    NSRect bar = NSMakeRect(saved.origin.x, top - PLACE_TITLE_BAR, saved.size.width, PLACE_TITLE_BAR);
    if (mac_frame_intersects_visible_screens(bar, visible, count)) return saved;
    saved.origin.x = round(NSMidX(room) - saved.size.width / 2.0);
    saved.origin.y = round(NSMidY(room) - saved.size.height / 2.0);
    return saved;
}

static NSString *place_set_name(const PlaceDisplay *displays, size_t count) {
    NSMutableArray<NSString *> *names = [NSMutableArray array];
    for (size_t i = 0u; i < count; i++) [names addObject:displays[i].name];
    return [[names sortedArrayUsingSelector:@selector(compare:)] componentsJoinedByString:@" "];
}

// From the top left corner of its display, because displays change sides and get other resolutions.
static NSDictionary *place_of_frame(NSRect frame, bool fills, size_t on, const PlaceDisplay *displays, size_t count) {
    NSRect display = displays[on].frame;
    return @{
        @"displays": place_set_name(displays, count),
        @"display": displays[on].name,
        @"left": @(NSMinX(frame) - NSMinX(display)),
        @"top": @(NSMaxY(display) - NSMaxY(frame)),
        @"width": @(frame.size.width),
        @"height": @(frame.size.height),
        @"fillsScreen": @(fills),
    };
}

static size_t place_display_under(NSRect frame, const PlaceDisplay *displays, size_t count) {
    size_t best = 0u;
    CGFloat most = 0.0;
    for (size_t i = 0u; i < count; i++) {
        NSRect part = NSIntersectionRect(frame, displays[i].frame);
        if (part.size.width * part.size.height > most) { most = part.size.width * part.size.height; best = i; }
    }
    return best;
}

// Preferences are a file that anybody can write, so nothing in it is taken for granted.
static NSArray<NSDictionary *> *places_checked(id list) {
    NSMutableArray *good = [NSMutableArray array];
    if (![list isKindOfClass:NSArray.class]) return good;
    for (id one in (NSArray *)list) {
        if (![one isKindOfClass:NSDictionary.class]) continue;
        bool ok = [one[@"displays"] isKindOfClass:NSString.class] && [one[@"display"] isKindOfClass:NSString.class];
        for (NSString *key in @[ @"left", @"top", @"width", @"height", @"fillsScreen" ]) {
            ok = ok && [one[key] isKindOfClass:NSNumber.class] && isfinite([one[key] doubleValue]);
        }
        if (ok && [one[@"width"] doubleValue] > 0.0 && [one[@"height"] doubleValue] > 0.0) [good addObject:one];
    }
    return good;
}

static NSArray<NSDictionary *> *places_with(NSArray<NSDictionary *> *places, NSDictionary *place) {
    NSMutableArray *next = [NSMutableArray arrayWithObject:place];
    for (NSDictionary *one in places) {
        if (next.count < PLACES_KEPT && ![one[@"displays"] isEqual:place[@"displays"]]) [next addObject:one];
    }
    return next;
}

// The one for the displays there are now, or else the newest.
static NSDictionary *place_for_displays(NSArray<NSDictionary *> *places, const PlaceDisplay *displays, size_t count) {
    NSString *set = place_set_name(displays, count);
    for (NSDictionary *one in places) if ([one[@"displays"] isEqualToString:set]) return one;
    return places.firstObject;
}

static NSRect place_frame(NSDictionary *place, const PlaceDisplay *displays, size_t count) {
    NSSize size = NSMakeSize([place[@"width"] doubleValue], [place[@"height"] doubleValue]);
    for (size_t i = 0u; i < count; i++) {
        if (![displays[i].name isEqual:place[@"display"]]) continue;
        NSRect display = displays[i].frame;
        return (NSRect){ { NSMinX(display) + [place[@"left"] doubleValue],
                           NSMaxY(display) - [place[@"top"] doubleValue] - size.height }, size };
    }
    // Its display is gone. The same corner of the main one would look like an accident.
    if (count == 0u) return (NSRect){ NSZeroPoint, size };
    NSRect room = displays[0].visible;
    size.width = MIN(size.width, room.size.width);
    size.height = MIN(size.height, room.size.height);
    return (NSRect){ { round(NSMidX(room) - size.width / 2.0), round(NSMidY(room) - size.height / 2.0) }, size };
}

static NSString *place_display_name(NSScreen *screen) {
    CGDirectDisplayID number = [screen.deviceDescription[@"NSScreenNumber"] unsignedIntValue];
    CFUUIDRef uuid = CGDisplayCreateUUIDFromDisplayID(number);
    if (!uuid) return [NSString stringWithFormat:@"%u", number];
    NSString *name = CFBridgingRelease(CFUUIDCreateString(NULL, uuid));
    CFRelease(uuid);
    return name;
}

static size_t read_displays(PlaceDisplay out[static 16]) {
    size_t count = 0u;
    for (NSScreen *screen in NSScreen.screens) {
        if (count < 16u) out[count++] = (PlaceDisplay){ place_display_name(screen), screen.frame, screen.visibleFrame };
    }
    return count;
}

static bool visit_place_name(void *shell, void *name) {
    return [((MacShell *)shell)->place_name isEqualToString:(__bridge NSString *)name];
}
// The windows of a kind that are open at once have places of their own: `main`, `main 2` and so on.
static NSString *free_place_name(NSString *kind) {
    for (NSUInteger i = 1u;; i++) {
        NSString *name = i == 1u ? kind : [NSString stringWithFormat:@"%@ %tu", kind, i];
        if (!ui_host_table_for_each(&g_shells, visit_place_name, (__bridge void *)name)) return name;
    }
}

static NSArray<NSDictionary *> *read_places(NSString *name) {
    return places_checked([NSUserDefaults.standardUserDefaults dictionaryForKey:PLACES_KEY][name]);
}

// What an earlier version of the app let AppKit keep, as "x y width height" and the display it was on.
static NSArray<NSDictionary *> *former_places(NSString *name, const PlaceDisplay *displays, size_t count) {
    NSString *kept = [NSUserDefaults.standardUserDefaults stringForKey:[@"NSWindow Frame " stringByAppendingString:name]];
    double x, y, w, h;
    if (!kept || count == 0u || sscanf(kept.UTF8String, "%lf %lf %lf %lf", &x, &y, &w, &h) != 4) return @[];
    NSRect frame = NSMakeRect(x, y, w, h);
    return places_checked(@[ place_of_frame(frame, false, place_display_under(frame, displays, count), displays, count) ]);
}

static void keep_place(uint64_t host) {
    BORROW_SHELL(s, host);
    if (!s || !s->window || !s->place_name || s->entering_fullscreen || s->fills_when_shown) return;
    PlaceDisplay displays[16];
    size_t count = read_displays(displays);
    if (count == 0u) return;
    NSUserDefaults *preferences = NSUserDefaults.standardUserDefaults;
    NSArray<NSDictionary *> *places = read_places(s->place_name);
    NSRect frame = s->window.frame;
    NSDictionary *place;
    if (s->window.styleMask & NSWindowStyleMaskFullScreen) {
        // It fills the display that it is on now, and goes back to the place it had.
        NSString *on = place_display_name(s->window.screen ?: NSScreen.mainScreen);
        NSMutableDictionary *last = [place_for_displays(places, displays, count) mutableCopy]
            ?: [place_of_frame(displays[0].visible, true, 0u, displays, count) mutableCopy];
        [last addEntriesFromDictionary:@{ @"displays": place_set_name(displays, count), @"display": on, @"fillsScreen": @YES }];
        place = last;
    } else {
        place = place_of_frame(frame, false, place_display_under(frame, displays, count), displays, count);
    }
    if ([places.firstObject isEqual:place]) return;
    NSMutableDictionary *all = [NSMutableDictionary dictionaryWithDictionary:[preferences dictionaryForKey:PLACES_KEY] ?: @{}];
    all[s->place_name] = places_with(places, place);
    [preferences setObject:all forKey:PLACES_KEY];
}

@implementation UiWinDelegate (Place)
- (void)keepPlace { keep_place(self.shellHandle); }
@end

static void place_changes(UiWinDelegate *delegate) {
    if (!delegate.keepsPlace) return;
    [NSObject cancelPreviousPerformRequestsWithTarget:delegate selector:@selector(keepPlace) object:nil];
    [delegate performSelector:@selector(keepPlace) withObject:nil afterDelay:PLACE_REST_S inModes:@[ NSRunLoopCommonModes ]];
}

static void place_closes(MacShell *s) {
    if (!s->place_name) return;
    [NSObject cancelPreviousPerformRequestsWithTarget:s->delegate selector:@selector(keepPlace) object:nil];
    keep_place(s->handle);
    s->place_name = nil;
}

uint64_t blood_ui_remember_place(uint64_t host, const uint8_t *name, uint64_t len, const uint8_t *former, uint64_t former_len) {
    // A replay always opens in the same place and leaves the person's alone.
    if (!name || len == 0u || (former_len > 0u && !former) || getenv("MISO_BACKGROUND")) return 0;
    @autoreleasepool {
        NSString *kind = [[NSString alloc] initWithBytes:name length:(NSUInteger)len encoding:NSUTF8StringEncoding];
        NSString *before = former_len ? [[NSString alloc] initWithBytes:former length:(NSUInteger)former_len encoding:NSUTF8StringEncoding] : nil;
        if (!kind) return 0;
        // The copies of ./b dev share one bundle id, and so these preferences. Each worktree has places of its own.
        NSString *worktree = [NSBundle.mainBundle objectForInfoDictionaryKey:@"MisoWorktree"];
        if (worktree) kind = [NSString stringWithFormat:@"%@ in %@", kind, worktree];
        NSString *own_name = free_place_name(kind);
        BORROW_SHELL(s, host);
        if (!s || s->headless || !s->window || s->is_overlay) return 0;
        NSWindow *win = s->window;
        s->place_name = own_name;
        s->delegate.keepsPlace = YES;
        PlaceDisplay displays[16];
        size_t count = read_displays(displays);
        NSArray<NSDictionary *> *places = read_places(own_name);
        if (places.count == 0u && before) places = former_places(before, displays, count);
        // One more of its kind opens a step beside the first.
        bool is_beside = places.count == 0u && own_name != kind;
        if (is_beside) places = read_places(kind);
        NSDictionary *place = place_for_displays(places, displays, count);
        if (!place) return 0;
        NSRect want = place_frame(place, displays, count);
        // Nobody resizes a panel but the app, so only its top left corner counts.
        if (s->is_panel) want = NSMakeRect(want.origin.x, NSMaxY(want) - win.frame.size.height, win.frame.size.width, win.frame.size.height);
        if (is_beside) want = NSOffsetRect(want, PLACE_TITLE_BAR, -PLACE_TITLE_BAR);
        CGFloat top = NSMaxY(want);
        want.size.width = MAX(want.size.width, win.contentMinSize.width);
        want.size.height = MAX(want.size.height, win.contentMinSize.height);
        want.origin.y = top - want.size.height;
        want = place_on_displays(want, displays, count);
        [win setFrame:want display:NO];
        s->fills_when_shown = !is_beside && [place[@"fillsScreen"] boolValue]
            && (win.collectionBehavior & NSWindowCollectionBehaviorFullScreenPrimary);
        if (s->is_panel) {
            s->has_origin = true;
            s->win_x = (float)want.origin.x;
            s->win_y = (float)want.origin.y;
        }
        float sc = s->ui_scale > 0.0f ? s->ui_scale : 1.0f;
        uint32_t w = (uint32_t)lround(want.size.width / sc), h = (uint32_t)lround(want.size.height / sc);
        blood_ui_set_logical_size(host, w, h);
        return (uint64_t)w << 32 | h;
    }
}
