#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#include <dlfcn.h>

static int disk_status(void) {
    typedef int32_t (*Preflight)(CFStringRef, CFDictionaryRef);
    static Preflight query;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        void *tcc = dlopen("/System/Library/PrivateFrameworks/TCC.framework/TCC", RTLD_LAZY);
        if (tcc) query = (Preflight)dlsym(tcc, "TCCAccessPreflight");
    });
    if (!query) return -1;
    return query(CFSTR("kTCCServiceSystemPolicyAllFiles"), NULL);
}

static const CGFloat CARD_WIDTH = 320, CARD_PADDING = 22, ARROW_SPAN = 36, GAP = 12;
typedef NS_ENUM(NSInteger, Pointer) { PointsNowhere, PointsRight, PointsLeft, PointsUp };

static NSPanel *guide;
static void hide_guide(void) {
    [guide orderOut:nil];
    guide = nil;
}

@interface CVGuidePanel : NSPanel
@end
@implementation CVGuidePanel
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
@end

@interface CVAppChip : NSView <NSDraggingSource>
@property(nonatomic, strong) NSURL *file;
@property(nonatomic, strong) NSImage *icon;
@property(nonatomic) BOOL hovered;
@end
@implementation CVAppChip
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
- (BOOL)mouseDownCanMoveWindow { return NO; }
- (NSView *)hitTest:(NSPoint)point { return NSPointInRect(point, self.frame) ? self : nil; }
- (BOOL)wantsUpdateLayer { return YES; }
- (void)updateLayer {
    self.layer.cornerRadius = 10;
    self.layer.cornerCurve = kCACornerCurveContinuous;
    self.layer.backgroundColor = [NSColor.secondaryLabelColor colorWithAlphaComponent:self.hovered ? 0.24 : 0.16].CGColor;
}
- (void)updateTrackingAreas {
    [super updateTrackingAreas];
    for (NSTrackingArea *old in self.trackingAreas) [self removeTrackingArea:old];
    NSTrackingAreaOptions options = NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect;
    [self addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect options:options owner:self userInfo:nil]];
}
- (void)mouseEntered:(NSEvent *)event { self.hovered = YES; self.needsDisplay = YES; }
- (void)mouseExited:(NSEvent *)event { self.hovered = NO; self.needsDisplay = YES; }
- (void)resetCursorRects { [self addCursorRect:self.bounds cursor:NSCursor.openHandCursor]; }
- (void)mouseDown:(NSEvent *)event {}
- (void)mouseDragged:(NSEvent *)event {
    NSPoint at = [self convertPoint:event.locationInWindow fromView:nil];
    NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:self.file];
    [item setDraggingFrame:NSMakeRect(at.x - 24, at.y - 24, 48, 48) contents:self.icon];
    [self beginDraggingSessionWithItems:@[item] event:event source:self];
}
- (NSDragOperation)draggingSession:(NSDraggingSession *)session sourceOperationMaskForDraggingContext:(NSDraggingContext)c {
    return NSDragOperationCopy;
}
- (void)draggingSession:(NSDraggingSession *)session endedAtPoint:(NSPoint)at operation:(NSDragOperation)done {
    if (done != NSDragOperationNone) hide_guide();
}
@end

static NSTextField *words(NSString *text, NSFontTextStyle style, NSFontWeight weight, NSColor *color) {
    NSTextField *field = [NSTextField labelWithString:text];
    NSFont *font = [NSFont preferredFontForTextStyle:style options:@{}];
    field.font = weight == NSFontWeightRegular ? font : [NSFont systemFontOfSize:font.pointSize weight:weight];
    field.textColor = color;
    return field;
}

static NSStackView *row(NSArray<NSView *> *views, CGFloat spacing) {
    NSStackView *stack = [NSStackView stackViewWithViews:views];
    stack.spacing = spacing;
    stack.alignment = NSLayoutAttributeCenterY;
    return stack;
}

static void sized(NSView *view, CGFloat width, CGFloat height) {
    view.translatesAutoresizingMaskIntoConstraints = NO;
    if (width > 0) [view.widthAnchor constraintEqualToConstant:width].active = YES;
    if (height > 0) [view.heightAnchor constraintEqualToConstant:height].active = YES;
}

static NSView *step(NSString *number, NSString *title) {
    NSBox *badge = [[NSBox alloc] init];
    badge.boxType = NSBoxCustom;
    badge.borderWidth = 0;
    badge.cornerRadius = 10;
    badge.contentViewMargins = NSZeroSize;
    badge.fillColor = [NSColor.controlAccentColor colorWithAlphaComponent:0.15];
    sized(badge, 20, 20);
    NSTextField *digit = words(number, NSFontTextStyleCaption1, NSFontWeightBold, NSColor.controlAccentColor);
    digit.translatesAutoresizingMaskIntoConstraints = NO;
    digit.accessibilityElement = NO;
    [badge addSubview:digit];
    [digit.centerXAnchor constraintEqualToAnchor:badge.centerXAnchor].active = YES;
    [digit.centerYAnchor constraintEqualToAnchor:badge.centerYAnchor].active = YES;
    return row(@[badge, words(title, NSFontTextStyleCallout, NSFontWeightRegular, NSColor.labelColor)], 10);
}

static NSView *chip(NSURL *app) {
    CVAppChip *view = [[CVAppChip alloc] init];
    view.wantsLayer = YES;
    view.file = app;
    view.icon = NSApp.applicationIconImage;
    sized(view, 0, 52);
    NSString *name = [[NSFileManager.defaultManager displayNameAtPath:app.path] stringByDeletingPathExtension];
    NSImageView *icon = [NSImageView imageViewWithImage:view.icon];
    sized(icon, 36, 36);
    NSImageView *hand = [NSImageView imageViewWithImage:[NSImage imageWithSystemSymbolName:@"hand.draw" accessibilityDescription:nil]];
    hand.contentTintColor = NSColor.secondaryLabelColor;
    NSStackView *parts = row(@[icon, words(name, NSFontTextStyleBody, NSFontWeightMedium, NSColor.labelColor), hand], 10);
    parts.translatesAutoresizingMaskIntoConstraints = NO;
    [view addSubview:parts];
    [parts.leadingAnchor constraintEqualToAnchor:view.leadingAnchor constant:12].active = YES;
    [parts.trailingAnchor constraintEqualToAnchor:view.trailingAnchor constant:-12].active = YES;
    [parts.centerYAnchor constraintEqualToAnchor:view.centerYAnchor].active = YES;
    view.toolTip = @"Drag Codevisor into the Full Disk Access list";
    view.accessibilityElement = YES;
    view.accessibilityRole = NSAccessibilityImageRole;
    view.accessibilityLabel = name;
    view.accessibilityHelp = @"Drag onto the Full Disk Access list in System Settings";
    return view;
}

static NSImage *card_mask(void) {
    NSImage *mask = [NSImage imageWithSize:NSMakeSize(33, 33) flipped:NO drawingHandler:^BOOL(NSRect bounds) {
        [NSColor.blackColor set];
        [[NSBezierPath bezierPathWithRoundedRect:bounds xRadius:16 yRadius:16] fill];
        return YES;
    }];
    mask.capInsets = NSEdgeInsetsMake(16, 16, 16, 16);
    mask.resizingMode = NSImageResizingModeStretch;
    return mask;
}

static NSView *card(NSURL *app) {
    NSVisualEffectView *back = [[NSVisualEffectView alloc] init];
    back.material = NSVisualEffectMaterialPopover;
    back.state = NSVisualEffectStateActive;
    back.maskImage = card_mask();
    NSProgressIndicator *wheel = [[NSProgressIndicator alloc] init];
    wheel.style = NSProgressIndicatorStyleSpinning;
    wheel.controlSize = NSControlSizeSmall;
    [wheel startAnimation:nil];
    NSBox *line = [[NSBox alloc] init];
    line.boxType = NSBoxSeparator;
    sized(line, CARD_WIDTH - 2 * CARD_PADDING, 0);
    NSView *piece = chip(app);
    NSStackView *indented = row(@[piece], 0);
    indented.edgeInsets = NSEdgeInsetsMake(0, 30, 0, 0);
    NSView *title = words(@"Give Codevisor Full Disk Access", NSFontTextStyleHeadline, NSFontWeightBold, NSColor.labelColor);
    NSView *first = step(@"1", @"Drag this into the list"), *second = step(@"2", @"Confirm with Touch ID or your password");
    NSView *waits = row(@[wheel, words(@"Waiting for access…", NSFontTextStyleCallout, NSFontWeightRegular, NSColor.secondaryLabelColor)], 8);
    NSStackView *all = [NSStackView stackViewWithViews:@[title, first, indented, second, line, waits]];
    all.orientation = NSUserInterfaceLayoutOrientationVertical;
    all.alignment = NSLayoutAttributeLeading;
    all.spacing = 18;
    all.edgeInsets = NSEdgeInsetsMake(CARD_PADDING, CARD_PADDING, CARD_PADDING, CARD_PADDING);
    [all setCustomSpacing:10 afterView:first];
    [all setCustomSpacing:16 afterView:indented];
    sized(all, CARD_WIDTH, 0);
    [back addSubview:all];
    back.frame = (NSRect){ .size = all.fittingSize };
    [all.leadingAnchor constraintEqualToAnchor:back.leadingAnchor].active = YES;
    [all.topAnchor constraintEqualToAnchor:back.topAnchor].active = YES;
    return back;
}

static NSView *arrow(Pointer pointer, NSSize size) {
    NSString *symbol = pointer == PointsRight ? @"arrow.right" : pointer == PointsLeft ? @"arrow.left" : @"arrow.up";
    NSImageSymbolConfiguration *bold = [NSImageSymbolConfiguration configurationWithPointSize:22 weight:NSFontWeightBold];
    NSImage *image = [[NSImage imageWithSystemSymbolName:symbol accessibilityDescription:nil] imageWithSymbolConfiguration:bold];
    NSImageView *view = [NSImageView imageViewWithImage:image];
    view.contentTintColor = NSColor.controlAccentColor;
    view.frame = (NSRect){ .size = size };
    view.accessibilityElement = NO;
    view.wantsLayer = YES;
    if (NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) return view;
    CABasicAnimation *nudge = [CABasicAnimation animationWithKeyPath:pointer == PointsUp ? @"transform.translation.y" : @"transform.translation.x"];
    nudge.toValue = pointer == PointsLeft ? @-4 : @4;
    nudge.duration = 0.6;
    nudge.autoreverses = YES;
    nudge.repeatCount = HUGE_VALF;
    nudge.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];
    [view.layer addAnimation:nudge forKey:@"nudge"];
    return view;
}

static NSRect settings_frame(void) {
    NSRunningApplication *app = [NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.apple.systempreferences"].firstObject;
    if (!app) return NSZeroRect;
    CGWindowListOption shown = kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements;
    NSArray<NSDictionary *> *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(shown, kCGNullWindowID));
    CGRect largest = CGRectZero;
    for (NSDictionary *one in windows) {
        CGRect r;
        if ([one[(id)kCGWindowOwnerPID] intValue] != app.processIdentifier || [one[(id)kCGWindowLayer] intValue] != 0) continue;
        if (!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)one[(id)kCGWindowBounds], &r)) continue;
        if (r.size.width <= 300 || r.size.height <= 200) continue;
        if (r.size.width * r.size.height > largest.size.width * largest.size.height) largest = r;
    }
    if (CGRectIsEmpty(largest)) return NSZeroRect;
    CGFloat height = NSScreen.screens.firstObject.frame.size.height;
    return NSMakeRect(largest.origin.x, height - CGRectGetMaxY(largest), largest.size.width, largest.size.height);
}

static void put_guide(NSView *content, NSRect frame, Pointer pointer) {
    NSSize size = content.frame.size;
    NSView *all = [[NSView alloc] initWithFrame:(NSRect){ .size = frame.size }];
    content.frameOrigin = pointer == PointsLeft ? NSMakePoint(ARROW_SPAN, 0) : NSZeroPoint;
    [all addSubview:content];
    if (pointer != PointsNowhere) {
        NSView *sign = arrow(pointer, pointer == PointsUp ? NSMakeSize(size.width, ARROW_SPAN) : NSMakeSize(ARROW_SPAN, size.height));
        sign.frameOrigin = pointer == PointsRight ? NSMakePoint(size.width, 0) : pointer == PointsUp ? NSMakePoint(0, size.height) : NSZeroPoint;
        [all addSubview:sign];
    }
    guide.contentView = all;
    [guide setFrame:frame display:YES];
    [guide orderFrontRegardless];
}

static void place_guide(NSPanel *panel, NSView *content, int tries) {
    if (guide != panel) return;
    NSRect there = settings_frame();
    if (NSIsEmptyRect(there) && tries > 0) {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ place_guide(panel, content, tries - 1); });
        return;
    }
    NSSize size = content.frame.size;
    NSRect visible = NSScreen.mainScreen.visibleFrame;
    if (NSIsEmptyRect(there)) {
        put_guide(content, NSMakeRect(NSMidX(visible) - size.width / 2, NSMinY(visible) + 2 * GAP, size.width, size.height), PointsNowhere);
        return;
    }
    for (NSScreen *screen in NSScreen.screens) if (NSIntersectsRect(screen.frame, there)) { visible = screen.visibleFrame; break; }
    CGFloat wide = size.width + ARROW_SPAN, tall = size.height + ARROW_SPAN, y = NSMidY(there) - size.height / 2;
    NSRect left = NSMakeRect(NSMinX(there) - wide - GAP, y, wide, size.height), right = NSMakeRect(NSMaxX(there) + GAP, y, wide, size.height);
    NSRect below = NSMakeRect(NSMidX(there) - size.width / 2, NSMinY(there) - tall - GAP, size.width, tall);
    if (NSContainsRect(visible, left)) put_guide(content, left, PointsRight);
    else if (NSContainsRect(visible, right)) put_guide(content, right, PointsLeft);
    else if (NSContainsRect(visible, below)) put_guide(content, below, PointsUp);
    else put_guide(content, NSMakeRect(NSMinX(there) + GAP, NSMinY(there) + GAP, size.width, size.height), PointsNowhere);
}

static void show_guide(NSURL *app) {
    hide_guide();
    NSPanel *panel = [[CVGuidePanel alloc] initWithContentRect:NSZeroRect
                                                     styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                                                       backing:NSBackingStoreBuffered defer:NO];
    panel.title = @"Full Disk Access";
    panel.releasedWhenClosed = NO;
    panel.hidesOnDeactivate = NO;
    panel.opaque = NO;
    panel.backgroundColor = NSColor.clearColor;
    panel.hasShadow = YES;
    panel.level = NSFloatingWindowLevel;
    panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
    guide = panel;
    place_guide(panel, card(app), 40);
}

uint64_t cv_disk_access(uint64_t action) {
    @autoreleasepool {
        if (action == 2) {
            dispatch_async(dispatch_get_main_queue(), ^{ hide_guide(); });
            return 1;
        }
        NSURL *app = NSBundle.mainBundle.bundleURL;
        if (![app.pathExtension.lowercaseString isEqualToString:@"app"]) return 4;
        if (action == 1) {
            NSURL *url = [NSURL URLWithString:@"x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"];
            if (![NSWorkspace.sharedWorkspace openURL:url]) return 0;
            dispatch_async(dispatch_get_main_queue(), ^{ show_guide(app); });
            return 1;
        }
        static int initial = -1;
        int now = disk_status();
        if (initial < 0 && now >= 0) initial = now;
        if (now == 0) {
            dispatch_async(dispatch_get_main_queue(), ^{ hide_guide(); });
            return initial == 0 ? 2 : 5;
        }
        return now == 1 ? 3 : 1;
    }
}
