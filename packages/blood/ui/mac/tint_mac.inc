// The tint of a dark window. macOS mixes the colors of the desktop into the background of each dark window, and into its
// sidebar a little differently. It does that outside of the app, where Metal never sees it. So a window of AppKit's own,
// with a sidebar, stands exactly behind ours for a moment, and the app reads the two colors off a picture of it.
// An app may take pictures of its own windows without asking the person (getCurrentProcessShareableContent…).
//
// The tint depends on the picture of the desktop and on where the window is. It is the same everywhere in one window.
// Light windows have none that can be seen.
#include <dlfcn.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>

static NSString *const TINT_KEY = @"UiDesktopTint";
// After the window has come to rest, and for AppKit to draw the other one.
static const NSTimeInterval TINT_REST_S = 0.4, TINT_DRAW_S = 0.25;
// The desktop can change at any time without a word, so coming back to the app asks again, but not each time.
static const NSTimeInterval TINT_FRESH_S = 30.0;
enum { TINT_SIDEBAR_W = 200, TINT_LEAST_W = 400, TINT_BRIGHTEST = 110 };

typedef struct { uint8_t page[3], pane[3]; bool known; } TintColors;
static TintColors g_tint;

static void tint_load(void) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        NSArray *kept = [NSUserDefaults.standardUserDefaults arrayForKey:TINT_KEY];
        if (kept.count != 6u) return;
        for (NSUInteger i = 0; i < 6u; i++) {
            if (![kept[i] isKindOfClass:NSNumber.class]) return;
            NSInteger level = [kept[i] integerValue];
            if (level < 0 || level > TINT_BRIGHTEST) return;
            (i < 3u ? g_tint.page : g_tint.pane)[i % 3u] = (uint8_t)level;
        }
        g_tint.known = true;
    });
}
static void tint_keep(void) {
    NSMutableArray *all = [NSMutableArray new];
    for (NSUInteger i = 0; i < 6u; i++) [all addObject:@((i < 3u ? g_tint.page : g_tint.pane)[i % 3u])];
    [NSUserDefaults.standardUserDefaults setObject:all forKey:TINT_KEY];
}

// The color at this place of the picture, from the left and the top. False when it can't be the back of a dark window.
static bool tint_pixel(CGImageRef image, size_t x, size_t y, uint8_t out[3]) {
    uint8_t px[4] = {0};
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef to = CGBitmapContextCreate(px, 1, 1, 8, 4, space, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
    CGColorSpaceRelease(space);
    if (!to) return false;
    size_t w = CGImageGetWidth(image), h = CGImageGetHeight(image);
    CGContextDrawImage(to, CGRectMake(-(CGFloat)x, -(CGFloat)(h - 1u - y), (CGFloat)w, (CGFloat)h), image);
    CGContextRelease(to);
    memcpy(out, px, 3);
    return px[3] == 255u && px[0] <= TINT_BRIGHTEST && px[1] <= TINT_BRIGHTEST && px[2] <= TINT_BRIGHTEST;
}

@interface UiDesktopTint : NSObject
@property uint64_t shellHandle;
@property (weak) NSWindow *window;
@property (strong) NSWindow *sample;
@property NSRect readFrame;
@property NSTimeInterval readAt;
@end
@implementation UiDesktopTint
- (instancetype)initWithShell:(uint64_t)host window:(NSWindow *)win {
    if (!(self = [super init])) return nil;
    _shellHandle = host;
    _window = win;
    NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
    for (NSNotificationName n in @[ NSWindowDidMoveNotification, NSWindowDidResizeNotification, NSWindowDidChangeScreenNotification,
                                    NSWindowDidBecomeKeyNotification, NSWindowDidDeminiaturizeNotification ]) {
        [nc addObserver:self selector:@selector(ask) name:n object:win];
    }
    for (NSNotificationName n in @[ NSWindowWillCloseNotification, NSWindowWillMiniaturizeNotification,
                                    NSWindowWillEnterFullScreenNotification ]) {
        [nc addObserver:self selector:@selector(stop) name:n object:win];
    }
    [NSWorkspace.sharedWorkspace.notificationCenter addObserver:self selector:@selector(ask)
        name:NSWorkspaceActiveSpaceDidChangeNotification object:nil];
    return self;
}
- (void)dealloc {
    [NSNotificationCenter.defaultCenter removeObserver:self];
    [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:self];
}
- (void)stop {
    [NSObject cancelPreviousPerformRequestsWithTarget:self];
    [self.sample orderOut:nil];
    self.sample = nil;
}
// Each step of a move asks again, so only the last one is read.
- (void)ask {
    [self stop];
    [self performSelector:@selector(show) withObject:nil afterDelay:TINT_REST_S];
}
- (bool)isWanted {
    NSWindow *win = self.window;
    if (!win.visible || win.miniaturized || win.inLiveResize || win.frame.size.width < TINT_LEAST_W) return false;
    if (!(win.occlusionState & NSWindowOcclusionStateVisible) && !look_forced("desktop-tint")) return false;
    if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceTransparency) return false;
    NSAppearanceName name = [win.effectiveAppearance bestMatchFromAppearancesWithNames:@[ NSAppearanceNameAqua, NSAppearanceNameDarkAqua ]];
    if (![name isEqualToString:NSAppearanceNameDarkAqua]) return false;
    bool fresh = self.readAt > 0.0 && NSProcessInfo.processInfo.systemUptime - self.readAt < TINT_FRESH_S;
    return !(fresh && NSEqualRects(self.readFrame, win.frame));
}
- (void)show {
    if (![self isWanted]) return;
    NSWindow *win = self.window;
    NSWindow *sample = [[NSWindow alloc] initWithContentRect:win.frame
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskResizable | NSWindowStyleMaskFullSizeContentView
        backing:NSBackingStoreBuffered defer:NO];
    sample.releasedWhenClosed = NO;
    sample.animationBehavior = NSWindowAnimationBehaviorNone;
    sample.appearance = win.effectiveAppearance;
    sample.titlebarAppearsTransparent = YES;
    sample.hasShadow = NO;
    sample.ignoresMouseEvents = YES;
    sample.excludedFromWindowsMenu = YES;
    sample.accessibilityElement = NO;
    sample.collectionBehavior = NSWindowCollectionBehaviorTransient | NSWindowCollectionBehaviorIgnoresCycle
        | NSWindowCollectionBehaviorFullScreenAuxiliary;
    NSSplitViewController *split = [NSSplitViewController new];
    NSViewController *side = [NSViewController new], *page = [NSViewController new];
    side.view = [NSView new];
    page.view = [NSView new];
    NSSplitViewItem *bar = [NSSplitViewItem sidebarWithViewController:side];
    bar.minimumThickness = TINT_SIDEBAR_W;
    bar.maximumThickness = TINT_SIDEBAR_W;
    [split addSplitViewItem:bar];
    [split addSplitViewItem:[NSSplitViewItem splitViewItemWithViewController:page]];
    sample.contentViewController = split;
    [sample setFrame:win.frame display:YES];
    sample.level = win.level;
    [sample orderWindow:NSWindowBelow relativeTo:win.windowNumber];
    self.sample = sample;
    [self performSelector:@selector(read) withObject:nil afterDelay:TINT_DRAW_S];
}
- (void)read {
    NSWindow *sample = self.sample;
    if (!sample) return;
    if (@available(macOS 14.4, *)) {
        static dispatch_once_t once;
        dispatch_once(&once, ^{
            (void)dlopen("/System/Library/Frameworks/ScreenCaptureKit.framework/ScreenCaptureKit", RTLD_LAZY);
        });
        Class contents = NSClassFromString(@"SCShareableContent");
        if (!contents) { [self stop]; return; }
        CGWindowID number = (CGWindowID)sample.windowNumber;
        NSSize size = sample.frame.size;
        __weak UiDesktopTint *me = self;
        void (^done)(CGImageRef) = ^(CGImageRef image) {
            TintColors got = {0};
            if (image) {
                size_t w = CGImageGetWidth(image), h = CGImageGetHeight(image);
                got.known = w > 2u * TINT_SIDEBAR_W - 1u && h > 2u
                    && tint_pixel(image, TINT_SIDEBAR_W / 2u, h * 3u / 4u, got.pane)
                    && tint_pixel(image, (w + TINT_SIDEBAR_W) / 2u, h * 3u / 4u, got.page);
            }
            dispatch_async(dispatch_get_main_queue(), ^{ [me use:got from:number]; });
        };
        [contents getCurrentProcessShareableContentWithCompletionHandler:^(SCShareableContent *content, NSError *error) {
            (void)error;
            SCWindow *own = nil;
            for (SCWindow *one in content.windows) { if (one.windowID == number) own = one; }
            if (!own) { done(NULL); return; }
            SCContentFilter *filter = [[NSClassFromString(@"SCContentFilter") alloc] initWithDesktopIndependentWindow:own];
            SCStreamConfiguration *look = [NSClassFromString(@"SCStreamConfiguration") new];
            look.width = (size_t)size.width;
            look.height = (size_t)size.height;
            look.showsCursor = NO;
            [NSClassFromString(@"SCScreenshotManager") captureImageWithFilter:filter configuration:look
                completionHandler:^(CGImageRef image, NSError *failed) { (void)failed; done(image); }];
        }];
    } else [self stop];
}
- (void)use:(TintColors)got from:(CGWindowID)number {
    // Another one is on its way when the window has moved meanwhile.
    if (!self.sample || (CGWindowID)self.sample.windowNumber != number) return;
    self.readFrame = self.sample.frame;
    self.readAt = NSProcessInfo.processInfo.systemUptime;
    [self stop];
    if (!got.known || (g_tint.known && memcmp(&g_tint, &got, sizeof got) == 0)) return;
    g_tint = got;
    tint_keep();
    BORROW_SHELL(s, self.shellHandle);
    if (s && inbox_push(s, (HostEvent){ .kind = UI_EV_LOOK, .t_ns = shell_now_ns(s) })) post_wakeup_event();
}
@end

static const char g_tint_key;

static void tint_write(const uint8_t from[3], float *px) {
    for (uint32_t i = 0; i < 3u; i++) px[i] = look_linear(from[i] / 255.0);
    px[3] = 1.0f;
}
// Puts the tint into the colors of this dark window, and sees to it that it stays right.
static void tint_apply(MacShell *s, NSWindow *win, uint64_t host, bool plain, float *out, uint64_t count) {
    if (s->is_panel || s->in_pane || (getenv("MISO_BACKGROUND") != NULL && !look_forced("desktop-tint"))) return;
    tint_load();
    UiDesktopTint *tint = objc_getAssociatedObject(win, &g_tint_key);
    if (!tint) {
        tint = [[UiDesktopTint alloc] initWithShell:host window:win];
        objc_setAssociatedObject(win, &g_tint_key, tint, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        [tint ask];
    }
    if (plain || !g_tint.known || count < (LOOK_COLORS + 1u) * 4u) return;
    // The window, the text and the control background, and the pane after the last of the system's colors.
    for (uint32_t i = 9; i <= 12u; i++) { if (i != 11u) tint_write(g_tint.page, out + i * 4u); }
    tint_write(g_tint.pane, out + LOOK_COLORS * 4u);
    set_content_color(s, [NSColor colorWithSRGBRed:g_tint.page[0] / 255.0 green:g_tint.page[1] / 255.0
        blue:g_tint.page[2] / 255.0 alpha:1.0]);
}
