// The keys that macOS keeps for itself, such as ⌘Tab and ⌘Space, for a window that passes its keys on to another
// computer (ui.IME_RAW_KEYS). They never reach a window, so a tap takes every key before the system does. macOS only
// allows that to an app with Accessibility. Without it the window gets the keys that it always gets.
//
// The tap has a thread of its own: while it decides about a key, all of this Mac waits for that key.

typedef enum { KEY_STAYS, KEY_GOES, KEY_DOES_BOTH } KeyWay;
typedef struct { uint16_t code; uint64_t mods; } KeyChord;
// AppleSymbolicHotKeys: the whole screen, a part of it, and the panel with the options. The even ones go to the clipboard.
static const struct { int number; KeyChord usual; } SCREENSHOT_KEYS[] = {
    { 28, { 20, kCGEventFlagMaskShift | kCGEventFlagMaskCommand } },
    { 29, { 20, kCGEventFlagMaskShift | kCGEventFlagMaskCommand | kCGEventFlagMaskControl } },
    { 30, { 21, kCGEventFlagMaskShift | kCGEventFlagMaskCommand } },
    { 31, { 21, kCGEventFlagMaskShift | kCGEventFlagMaskCommand | kCGEventFlagMaskControl } },
    { 184, { 23, kCGEventFlagMaskShift | kCGEventFlagMaskCommand } },
    { 181, { 22, kCGEventFlagMaskShift | kCGEventFlagMaskCommand } },
    { 182, { 22, kCGEventFlagMaskShift | kCGEventFlagMaskCommand | kCGEventFlagMaskControl } },
};
#define SCREENSHOT_COUNT (sizeof SCREENSHOT_KEYS / sizeof *SCREENSHOT_KEYS)
#define CHORD_MODS ((uint64_t)(kCGEventFlagMaskShift | kCGEventFlagMaskCommand | kCGEventFlagMaskControl | kCGEventFlagMaskAlternate))

// Whose keys go where. The thread of the tap reads it, and the main thread changes it.
typedef struct {
    uint64_t host;       // The window that gets them. 0: nobody, and every key stays.
    bool     shots_stay;
    KeyChord shots[SCREENSHOT_COUNT];
    bool     in_shot;    // A screenshot has begun here, and macOS hears Space, Return and Escape.
    uint16_t here[8];    // Held, and their release stays too.
    uint32_t here_count;
} KeyPlan;
static pthread_mutex_t g_tap_mu = PTHREAD_MUTEX_INITIALIZER;
static KeyPlan g_tap_plan;
static CFMachPortRef g_tap;

static bool key_ends_shot(uint16_t code) { return code == 53 || code == 49 || code == 36 || code == 76; }

static KeyWay key_way(KeyPlan *plan, CGEventType type, uint16_t code, uint64_t flags, bool typed_by_us) {
    if (plan->host == 0uLL || typed_by_us) return KEY_STAYS;
    if (type == kCGEventFlagsChanged) return plan->in_shot ? KEY_DOES_BOTH : KEY_GOES;
    uint32_t held = 0u;
    while (held < plan->here_count && plan->here[held] != code) held++;
    if (type == kCGEventKeyUp) {
        if (held == plan->here_count) return KEY_GOES;
        plan->here[held] = plan->here[--plan->here_count];
        return KEY_STAYS;
    }
    uint64_t mods = flags & CHORD_MODS;
    bool stays = held < plan->here_count;
    for (size_t i = 0; plan->shots_stay && !stays && i < SCREENSHOT_COUNT; i++) {
        stays = plan->shots[i].code == code && plan->shots[i].mods == mods;
    }
    stays = stays || (plan->in_shot && key_ends_shot(code) && (mods & ~(uint64_t)kCGEventFlagMaskShift) == 0u);
    if (!stays) return KEY_GOES;
    plan->in_shot = true;
    if (held == plan->here_count && held < 8u) plan->here[plan->here_count++] = code;
    return KEY_STAYS;
}

// What the person chose in System Settings, or what macOS comes with. 65535 is a shortcut without a key.
static KeyChord screenshot_chord(NSDictionary *all, size_t i) {
    NSDictionary *one = [all isKindOfClass:NSDictionary.class] ? all[@(SCREENSHOT_KEYS[i].number).stringValue] : nil;
    NSDictionary *value = [one isKindOfClass:NSDictionary.class] ? one[@"value"] : nil;
    NSArray *numbers = [value isKindOfClass:NSDictionary.class] ? value[@"parameters"] : nil;
    if (![numbers isKindOfClass:NSArray.class] || numbers.count < 3u) return SCREENSHOT_KEYS[i].usual;
    for (NSNumber *n in numbers) if (![n isKindOfClass:NSNumber.class]) return SCREENSHOT_KEYS[i].usual;
    if ([numbers[1] integerValue] == 65535) return SCREENSHOT_KEYS[i].usual;
    return (KeyChord){ [numbers[1] unsignedShortValue], [numbers[2] unsignedLongLongValue] & CHORD_MODS };
}

static void key_tap_deliver(uint64_t host, CGEventType type, CGEventRef taken) {
    BORROW_SHELL(s, host);
    NSEvent *e = s && s->raw_keys ? [NSEvent eventWithCGEvent:taken] : nil;
    if (!e) return;
    uint32_t kind = type == kCGEventKeyDown ? 7u : type == kCGEventKeyUp ? UI_EV_KEY_UP : UI_EV_MODS;
    push_raw_key(s, e, kind, shell_now_ns(s));
}

static CGEventRef key_tap_take(CGEventTapProxy proxy, CGEventType type, CGEventRef e, void *unused) {
    (void)proxy;
    (void)unused;
    if (type == kCGEventTapDisabledByTimeout) { CGEventTapEnable(g_tap, true); return e; }
    if (type != kCGEventKeyDown && type != kCGEventKeyUp && type != kCGEventFlagsChanged) return e;
    uint16_t code = (uint16_t)CGEventGetIntegerValueField(e, kCGKeyboardEventKeycode);
    bool typed_by_us = CGEventGetIntegerValueField(e, kCGEventSourceUserData) == UI_TYPED_BY_US;
    pthread_mutex_lock(&g_tap_mu);
    KeyWay way = key_way(&g_tap_plan, type, code, CGEventGetFlags(e), typed_by_us);
    uint64_t host = g_tap_plan.host;
    pthread_mutex_unlock(&g_tap_mu);
    CGEventRef copy = way == KEY_STAYS ? NULL : CGEventCreateCopy(e);
    if (!copy) return e;
    dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool { key_tap_deliver(host, type, copy); }
        CFRelease(copy);
    });
    return way == KEY_GOES ? NULL : e;
}

static void *key_tap_run(void *unused) {
    (void)unused;
    pthread_setname_np("ui.key-tap");
    pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0);
    CFRunLoopSourceRef source = CFMachPortCreateRunLoopSource(NULL, g_tap, 0);
    if (!source) return NULL;
    CFRunLoopAddSource(CFRunLoopGetCurrent(), source, kCFRunLoopCommonModes);
    CFRunLoopRun();
    return NULL;
}

// Made when it is first wanted, and then again each time until the person has allowed it. It is off while no window
// wants keys, so that typing elsewhere never goes through this app.
static bool key_tap_ready(void) {
    if (g_tap && CFMachPortIsValid(g_tap)) return true;
    CGEventMask keys = CGEventMaskBit(kCGEventKeyDown) | CGEventMaskBit(kCGEventKeyUp) | CGEventMaskBit(kCGEventFlagsChanged);
    g_tap = CGEventTapCreate(kCGSessionEventTap, kCGHeadInsertEventTap, kCGEventTapOptionDefault, keys, key_tap_take, NULL);
    if (!g_tap) return false;
    pthread_t thread;
    if (pthread_create(&thread, NULL, key_tap_run, NULL) != 0) {
        CFMachPortInvalidate(g_tap);
        CFRelease(g_tap);
        g_tap = NULL;
        return false;
    }
    pthread_detach(thread);
    return true;
}

static uint64_t key_tap_owner(bool *shots_stay) {
    if (!NSApp.isActive || NSApp.modalWindow || g_menus_tracking > 0u) return 0uLL;
    uint64_t host = 0uLL;
    MacShell *s = borrow_shell_for_nswindow(NSApp.keyWindow, &host);
    bool wants = s && s->raw_keys && !s->window.attachedSheet;
    if (s) *shots_stay = s->shots_stay;
    end_shell_borrow(s);
    return wants ? host : 0uLL;
}

static void key_tap_update(void) {
    KeyPlan plan = { 0 };
    plan.host = key_tap_owner(&plan.shots_stay);
    if (plan.host != 0uLL && !key_tap_ready()) plan.host = 0uLL;
    if (plan.host != 0uLL && plan.shots_stay) {
        NSDictionary *all = CFBridgingRelease(
            CFPreferencesCopyAppValue(CFSTR("AppleSymbolicHotKeys"), CFSTR("com.apple.symbolichotkeys")));
        for (size_t i = 0; i < SCREENSHOT_COUNT; i++) plan.shots[i] = screenshot_chord(all, i);
    }
    pthread_mutex_lock(&g_tap_mu);
    bool same = plan.host == g_tap_plan.host && plan.shots_stay == g_tap_plan.shots_stay;
    if (!same) g_tap_plan = plan;
    pthread_mutex_unlock(&g_tap_mu);
    if (!same && g_tap) CGEventTapEnable(g_tap, plan.host != 0uLL);
}

// The window may lose the keyboard at any time, and from then on every key belongs to somebody else.
static void key_tap_follow(void) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        for (NSNotificationName name in @[ NSWindowDidBecomeKeyNotification, NSWindowDidResignKeyNotification,
                NSWindowWillBeginSheetNotification, NSWindowDidEndSheetNotification,
                NSApplicationDidBecomeActiveNotification, NSApplicationDidResignActiveNotification,
                NSMenuDidBeginTrackingNotification, NSMenuDidEndTrackingNotification ]) {
            [NSNotificationCenter.defaultCenter addObserverForName:name object:nil queue:nil
                usingBlock:^(NSNotification *n) { (void)n; key_tap_update(); }];
        }
    });
    key_tap_update();
}

// A click in the window ends a screenshot that had begun.
static void key_tap_clicked(void) {
    pthread_mutex_lock(&g_tap_mu);
    g_tap_plan.in_shot = false;
    g_tap_plan.here_count = 0u;
    pthread_mutex_unlock(&g_tap_mu);
}

// Which keys go to the other computer. Everything around it needs a person's permission and a real keyboard.
bool ui_shell_test_key_tap(void) {
    @autoreleasepool {
        NSDictionary *mine = @{ @"30": @{ @"value": @{ @"parameters": @[ @65535, @97, @(kCGEventFlagMaskCommand) ] } },
            @"28": @{ @"value": @{ @"parameters": @[ @51, @65535, @0 ] } }, @"31": @"broken" };
        KeyPlan plan = { .host = 7uLL, .shots_stay = true };
        for (size_t i = 0; i < SCREENSHOT_COUNT; i++) plan.shots[i] = screenshot_chord(mine, i);
        const uint64_t cmd = kCGEventFlagMaskCommand, shift = kCGEventFlagMaskShift;
        struct { CGEventType type; uint16_t code; uint64_t flags; bool ours; KeyWay way; } keys[] = {
            { kCGEventKeyDown, 48, cmd, false, KEY_GOES },           // ⌘Tab
            { kCGEventKeyUp, 48, cmd, false, KEY_GOES },
            { kCGEventKeyDown, 49, 0u, false, KEY_GOES },
            { kCGEventKeyDown, 0, 0u, true, KEY_STAYS },
            { kCGEventKeyDown, 21, cmd | shift, false, KEY_GOES },   // The person has moved ⇧⌘4 to ⌘F6.
            { kCGEventFlagsChanged, 55, cmd, false, KEY_GOES },
            { kCGEventKeyDown, 97, cmd | kCGEventFlagMaskSecondaryFn, false, KEY_STAYS },
            { kCGEventKeyDown, 97, cmd, false, KEY_STAYS },
            { kCGEventFlagsChanged, 55, 0u, false, KEY_DOES_BOTH },
            { kCGEventKeyUp, 97, 0u, false, KEY_STAYS },
            { kCGEventKeyDown, 49, 0u, false, KEY_STAYS },           // Space takes a whole window.
            { kCGEventKeyUp, 49, 0u, false, KEY_STAYS },
            { kCGEventKeyDown, 49, cmd, false, KEY_GOES },
            { kCGEventKeyDown, 20, cmd | shift, false, KEY_STAYS },
        };
        for (size_t i = 0; i < sizeof keys / sizeof *keys; i++) {
            KeyWay way = key_way(&plan, keys[i].type, keys[i].code, keys[i].flags, keys[i].ours);
            if (way == keys[i].way) continue;
            fprintf(stderr, "key_tap failed: key %zu went %d\n", i, way);
            return false;
        }
        KeyPlan none = { 0 }, all = { .host = 7uLL };
        return key_way(&none, kCGEventKeyDown, 48, cmd, false) == KEY_STAYS &&
            key_way(&all, kCGEventKeyDown, 20, cmd | shift, false) == KEY_GOES;
    }
}
