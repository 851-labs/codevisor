#import "voice_pill.h"
#import "native_marks.h"
#include <math.h>

static NSString *const anchorKey = @"blood.voice.callPill.anchor";
static const CGFloat margin = 24;
static const CGFloat dragSlop = 3;
static const CGFloat pillHeight = 52;
static const CGFloat weights[] = {0.45, 0.8, 1, 0.7, 0.4};
static const NSUInteger pauseSamples = 6;
static const uint32_t speakingFloor = 10;

typedef NS_ENUM(NSInteger, PillAction) {
    PillMute = 1,
    PillEnd,
    PillChat
};

typedef NS_ENUM(NSUInteger, PillGesture) {
    PillIdle,
    PillPressed,
    PillDragging
};

static NSBezierPath *capsule(NSRect rect) {
    CGFloat radius = MIN(NSWidth(rect), NSHeight(rect)) / 2;
    return [NSBezierPath bezierPathWithRoundedRect:rect xRadius:radius yRadius:radius];
}

static NSPoint anchorOf(NSRect frame) {
    return NSMakePoint(NSMidX(frame), NSMinY(frame));
}

static NSString *elapsedTime(uint64_t seconds) {
    unsigned long long minutes = seconds / 60;
    unsigned long long remainder = seconds % 60;
    if (minutes < 60) return [NSString stringWithFormat:@"%llu:%02llu", minutes, remainder];
    return [NSString stringWithFormat:@"%llu:%02llu:%02llu", minutes / 60, minutes % 60, remainder];
}

@interface BloodPillPanel : NSPanel
@end

@implementation BloodPillPanel
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
@end

@interface BloodPillOutline : NSView
@end

@implementation BloodPillOutline
- (void)drawRect:(NSRect)dirtyRect {
    NSBezierPath *path = capsule(NSInsetRect(self.bounds, 0.25, 0.25));
    path.lineWidth = 0.5;
    [NSColor.separatorColor setStroke];
    [path stroke];
}
@end

@interface BloodPillAvatar : NSImageView
@property(nonatomic) BOOL fallback;
@end

@implementation BloodPillAvatar
- (BOOL)wantsUpdateLayer { return NO; }

- (void)drawRect:(NSRect)dirtyRect {
    [NSGraphicsContext saveGraphicsState];
    [[NSBezierPath bezierPathWithOvalInRect:self.bounds] addClip];
    if (self.fallback) {
        NSColor *top = [NSColor colorWithRed:0.65 green:0.67 blue:0.72 alpha:1];
        NSColor *bottom = [NSColor colorWithRed:0.52 green:0.54 blue:0.58 alpha:1];
        NSGradient *fill = [[NSGradient alloc] initWithStartingColor:top endingColor:bottom];
        [fill drawInRect:self.bounds angle:self.isFlipped ? 90 : -90];
    }
    [super drawRect:dirtyRect];
    [NSGraphicsContext restoreGraphicsState];
}
@end

@interface BloodPillBar : NSView
@property(nonatomic, strong) NSColor *tint;
@end

@implementation BloodPillBar
- (void)drawRect:(NSRect)dirtyRect {
    [self.tint setFill];
    [capsule(self.bounds) fill];
}
@end

@interface BloodVoicePill ()
@property(nonatomic, strong) NSPanel *panel;
- (void)placeAt:(NSPoint)anchor;
- (void)rememberAnchor;
@end

@interface BloodPillButton : NSButton
@property(nonatomic, weak) BloodVoicePill *owner;
@end

@implementation BloodPillButton {
    BOOL _hovered;
    PillGesture _gesture;
    NSPoint _grab;
    NSPoint _start;
}

- (instancetype)initWithFrame:(NSRect)frame {
    self = [super initWithFrame:frame];
    if (!self) return nil;
    self.title = @"";
    self.bordered = NO;
    self.imagePosition = NSImageOnly;
    NSTrackingAreaOptions options = NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect;
    [self addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect options:options owner:self userInfo:nil]];
    return self;
}

- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
- (BOOL)wantsUpdateLayer { return NO; }

- (void)mouseEntered:(NSEvent *)event {
    _hovered = YES;
    self.needsDisplay = YES;
}

- (void)mouseExited:(NSEvent *)event {
    _hovered = NO;
    self.needsDisplay = YES;
}

- (void)drawRect:(NSRect)dirtyRect {
    NSBezierPath *shape = capsule(self.bounds);
    if (self.tag != PillChat) {
        NSColor *fill = self.tag == PillEnd ? NSColor.systemRedColor : NSColor.quaternarySystemFillColor;
        [fill setFill];
        [shape fill];
    }
    if (self.enabled && (_hovered || self.highlighted)) {
        NSColor *color = self.tag == PillEnd ? NSColor.blackColor : NSColor.labelColor;
        [[color colorWithAlphaComponent:self.highlighted ? 0.18 : 0.08] setFill];
        [shape fill];
    }
    if (self.tag != PillChat) [super drawRect:dirtyRect];
}

- (void)mouseDown:(NSEvent *)event {
    if (self.tag != PillChat) {
        [super mouseDown:event];
        return;
    }
    _grab = [self.window convertPointToScreen:event.locationInWindow];
    _start = anchorOf(self.window.frame);
    _gesture = PillPressed;
}

- (void)mouseDragged:(NSEvent *)event {
    if (_gesture == PillIdle) return;
    NSPoint point = [self.window convertPointToScreen:event.locationInWindow];
    CGFloat dx = point.x - _grab.x;
    CGFloat dy = point.y - _grab.y;
    if (_gesture == PillPressed && fabs(dx) <= dragSlop && fabs(dy) <= dragSlop) return;
    _gesture = PillDragging;
    [self.owner placeAt:NSMakePoint(_start.x + dx, _start.y + dy)];
}

- (void)mouseUp:(NSEvent *)event {
    if (_gesture == PillIdle) return;
    [self mouseDragged:event];
    BOOL moved = _gesture == PillDragging;
    _gesture = PillIdle;
    if (moved) [self.owner rememberAnchor];
    else [self sendAction:self.action to:self.target];
}
@end

@implementation BloodVoicePill {
    __weak NSWindow *_window;
    NSTextField *_status;
    BloodPillButton *_mute;
    NSArray<NSImage *> *_marks;
    NSArray<BloodPillBar *> *_bars;
    NSMutableArray<NSNumber *> *_actions;
    NSUInteger _quiet;
}

- (instancetype)initWithWindow:(NSWindow *)window name:(NSString *)name avatar:(NSImage *)avatar marks:(NSArray *)marks {
    self = [super init];
    if (!self || ![marks isKindOfClass:NSArray.class] || marks.count != 4) return nil;
    NSMutableArray *images = [NSMutableArray arrayWithCapacity:4];
    const NSInteger sizes[] = {20, 17, 17, 19};
    for (NSString *path in marks) {
        if (![path isKindOfClass:NSString.class]) return nil;
        NSData *data = [path dataUsingEncoding:NSUTF8StringEncoding];
        NSImage *image = nativeMarkImage(data.bytes, data.length, sizes[images.count]);
        if (!image) return nil;
        [images addObject:image];
    }
    _marks = images;
    _window = window;
    _actions = [NSMutableArray array];
    [self buildPill:name avatar:avatar];
    [self updateLive:NO muted:NO elapsed:0 local:0 remote:0];
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(screensChanged:)
        name:NSApplicationDidChangeScreenParametersNotification object:nil];
    return self;
}

- (void)show {
    if (!_panel) return;
    if (!_panel.visible) [self placeAt:[self startingAnchor]];
    [_panel orderFrontRegardless];
}

- (void)updateLive:(BOOL)live muted:(BOOL)muted elapsed:(uint64_t)seconds local:(uint32_t)local remote:(uint32_t)remote {
    if (!_panel) return;
    [self updateMute:muted live:live];
    if (!live) {
        _quiet = pauseSamples;
        _status.stringValue = @"Connecting";
        [self updateBars:0 speaking:NO];
        return;
    }

    if (remote >= speakingFloor) _quiet = 0;
    else if (_quiet < pauseSamples) _quiet++;
    BOOL speaking = _quiet < pauseSamples;
    NSString *title = muted ? @"Muted" : @"Listening";
    if (speaking) title = @"Speaking";
    NSString *line = [NSString stringWithFormat:@"%@ · %@", title, elapsedTime(seconds)];
    if (![_status.stringValue isEqual:line]) _status.stringValue = line;
    uint32_t microphone = muted ? 0 : local;
    [self updateBars:speaking ? remote : microphone speaking:speaking];
}

- (uint64_t)takeAction {
    if (!_actions.count) return 0;
    uint64_t action = _actions.firstObject.unsignedLongLongValue;
    [_actions removeObjectAtIndex:0];
    return action;
}

- (void)close {
    [NSNotificationCenter.defaultCenter removeObserver:self];
    [_panel orderOut:nil];
    _panel = nil;
    _status = nil;
    _mute = nil;
    _bars = nil;
    [_actions removeAllObjects];
}

- (void)dealloc {
    [_panel orderOut:nil];
}

- (void)recordAction:(NSButton *)button {
    if (!_panel || !button.enabled || _actions.firstObject.integerValue == PillEnd) return;
    if (button.tag == PillEnd) [_actions removeAllObjects];
    [_actions addObject:@(button.tag)];
}

- (void)updateMute:(BOOL)muted live:(BOOL)live {
    if (_mute.enabled != live) _mute.enabled = live;
    NSString *title = muted ? @"Unmute" : @"Mute";
    if ([_mute.toolTip isEqual:title]) return;
    _mute.toolTip = title;
    _mute.accessibilityLabel = title;
    _mute.image = _marks[muted ? 2 : 1];
    _mute.contentTintColor = muted ? NSColor.systemRedColor : NSColor.labelColor;
}

- (void)updateBars:(uint32_t)level speaking:(BOOL)speaking {
    CGFloat loudness = fmin(1, sqrt(MIN(level, 1000u) / 1000.0) * 1.8);
    NSColor *tint = NSColor.controlAccentColor;
    if (!level) tint = [NSColor.secondaryLabelColor colorWithAlphaComponent:0.5];
    if (speaking) tint = NSColor.systemOrangeColor;
    BOOL animate = _panel.visible && !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
    [NSAnimationContext beginGrouping];
    NSAnimationContext.currentContext.duration = animate ? 0.12 : 0;
    for (NSUInteger i = 0; i < _bars.count; i++) {
        BloodPillBar *bar = _bars[i];
        CGFloat height = 3 + 15 * loudness * weights[i];
        NSRect frame = bar.frame;
        frame.origin.y = (pillHeight - height) / 2;
        frame.size.height = height;
        if (![bar.tint isEqual:tint]) {
            bar.tint = tint;
            bar.needsDisplay = YES;
        }
        if (NSEqualRects(frame, bar.frame)) continue;
        if (animate) [[bar animator] setFrame:frame];
        else bar.frame = frame;
    }
    [NSAnimationContext endGrouping];
}

- (NSArray *)savedAnchor {
    return [NSUserDefaults.standardUserDefaults arrayForKey:anchorKey];
}

- (void)setSavedAnchor:(NSArray *)point {
    [NSUserDefaults.standardUserDefaults setObject:point forKey:anchorKey];
}

- (void)rememberAnchor {
    if (!_panel) return;
    NSPoint point = anchorOf(_panel.frame);
    [self setSavedAnchor:@[@(point.x), @(point.y)]];
}

- (NSPoint)startingAnchor {
    NSArray *saved = [self savedAnchor];
    if (saved.count == 2 && [saved[0] isKindOfClass:NSNumber.class] && [saved[1] isKindOfClass:NSNumber.class]) {
        NSPoint point = NSMakePoint([saved[0] doubleValue], [saved[1] doubleValue]);
        if (isfinite(point.x) && isfinite(point.y)) return point;
    }
    NSRect home = _window.frame;
    if (NSIsEmptyRect(home)) home = NSScreen.mainScreen.visibleFrame;
    return NSMakePoint(NSMidX(home), NSMinY(home) + 64 - margin);
}

- (NSArray<NSValue *> *)visibleFrames {
    NSMutableArray *frames = [NSMutableArray array];
    for (NSScreen *screen in NSScreen.screens) {
        [frames addObject:[NSValue valueWithRect:screen.visibleFrame]];
    }
    return frames;
}

- (NSRect)visibleFrameAt:(NSPoint)point {
    NSRect nearest = NSZeroRect;
    CGFloat best = INFINITY;
    for (NSValue *value in [self visibleFrames]) {
        NSRect frame = value.rectValue;
        CGFloat dx = MAX(0, MAX(NSMinX(frame) - point.x, point.x - NSMaxX(frame)));
        CGFloat dy = MAX(0, MAX(NSMinY(frame) - point.y, point.y - NSMaxY(frame)));
        CGFloat distance = hypot(dx, dy);
        if (!NSIsEmptyRect(nearest) && distance >= best) continue;
        best = distance;
        nearest = frame;
        if (distance == 0) break;
    }
    return nearest;
}

- (void)placeAt:(NSPoint)anchor {
    NSRect visible = [self visibleFrameAt:anchor];
    NSSize size = _panel.frame.size;
    CGFloat x = anchor.x - size.width / 2;
    CGFloat y = anchor.y;
    if (!NSIsEmptyRect(visible)) {
        x = MAX(NSMinX(visible), MIN(x, NSMaxX(visible) - size.width));
        y = MAX(NSMinY(visible), MIN(y, NSMaxY(visible) - size.height));
    }
    [_panel setFrameOrigin:NSMakePoint(x, y)];
}

- (void)screensChanged:(NSNotification *)notification {
    if (_panel.visible) [self placeAt:anchorOf(_panel.frame)];
}

- (NSView *)makeSurface:(CGFloat)width {
    NSRect frame = NSMakeRect(0, 0, width + 2 * margin, pillHeight + 2 * margin);
    _panel = [[BloodPillPanel alloc] initWithContentRect:frame
        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:YES];
    _panel.level = NSFloatingWindowLevel;
    _panel.opaque = NO;
    _panel.backgroundColor = NSColor.clearColor;
    _panel.hasShadow = NO;
    _panel.movable = NO;
    _panel.hidesOnDeactivate = NO;
    _panel.releasedWhenClosed = NO;
    _panel.animationBehavior = NSWindowAnimationBehaviorNone;
    _panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
    _panel.accessibilityTitle = @"Voice call";

    NSVisualEffectView *material = [[NSVisualEffectView alloc] initWithFrame:NSInsetRect(frame, margin, margin)];
    material.material = NSVisualEffectMaterialPopover;
    material.state = NSVisualEffectStateActive;
    material.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    material.maskImage = [NSImage imageWithSize:material.bounds.size flipped:NO drawingHandler:^BOOL(NSRect rect) {
        [NSColor.blackColor setFill];
        [capsule(rect) fill];
        return YES;
    }];
    NSShadow *shadow = [NSShadow new];
    shadow.shadowColor = [NSColor.blackColor colorWithAlphaComponent:0.22];
    shadow.shadowBlurRadius = 12;
    shadow.shadowOffset = NSMakeSize(0, -5);
    material.wantsLayer = YES;
    material.shadow = shadow;
    [_panel.contentView addSubview:material];

    BloodPillOutline *surface = [[BloodPillOutline alloc] initWithFrame:material.bounds];
    surface.accessibilityElement = YES;
    surface.accessibilityRole = NSAccessibilityGroupRole;
    surface.accessibilityIdentifier = @"voice.call.pill";
    [material addSubview:surface];
    return surface;
}

- (BloodPillButton *)button:(PillAction)action frame:(NSRect)frame identifier:(NSString *)identifier {
    BloodPillButton *button = [[BloodPillButton alloc] initWithFrame:frame];
    button.owner = self;
    button.target = self;
    button.action = @selector(recordAction:);
    button.tag = action;
    button.accessibilityIdentifier = identifier;
    return button;
}

- (void)buildPill:(NSString *)name avatar:(NSImage *)avatar {
    NSTextField *label = [NSTextField labelWithString:name];
    label.font = [NSFont systemFontOfSize:13 weight:NSFontWeightSemibold];
    label.lineBreakMode = NSLineBreakByTruncatingTail;
    label.maximumNumberOfLines = 1;
    _status = [NSTextField labelWithString:@"Connecting · 00:00"];
    _status.font = [NSFont monospacedDigitSystemFontOfSize:11 weight:NSFontWeightRegular];
    _status.textColor = NSColor.secondaryLabelColor;
    _status.accessibilityIdentifier = @"voice.call.status";
    CGFloat textWidth = ceil(MAX(_status.intrinsicContentSize.width, MIN(180, label.intrinsicContentSize.width)));
    CGFloat meterX = 52 + textWidth + 12;
    CGFloat muteX = meterX + 25 + 12;
    NSView *surface = [self makeSurface:muteX + 32 + 8 + 48 + 10];

    BloodPillAvatar *image = [[BloodPillAvatar alloc] initWithFrame:NSMakeRect(8, 8, 36, 36)];
    image.accessibilityElement = NO;
    image.imageScaling = NSImageScaleProportionallyUpOrDown;
    image.image = avatar;
    if (!avatar) {
        image.fallback = YES;
        image.image = _marks[0];
        image.imageScaling = NSImageScaleNone;
        image.contentTintColor = NSColor.whiteColor;
    }
    [surface addSubview:image];
    label.frame = NSMakeRect(52, 26, textWidth, 17);
    _status.frame = NSMakeRect(52, 10, textWidth, 15);
    [surface addSubview:label];
    [surface addSubview:_status];
    [self addBarsTo:surface x:meterX];
    [self addButtonsTo:surface name:name muteX:muteX];
}

- (void)addBarsTo:(NSView *)surface x:(CGFloat)x {
    NSMutableArray *bars = [NSMutableArray array];
    for (NSUInteger i = 0; i < sizeof weights / sizeof weights[0]; i++) {
        BloodPillBar *bar = [[BloodPillBar alloc] initWithFrame:NSMakeRect(x + i * 5.5, 24.5, 3, 3)];
        bar.accessibilityElement = NO;
        [surface addSubview:bar];
        [bars addObject:bar];
    }
    _bars = [bars copy];
}

- (void)addButtonsTo:(NSView *)surface name:(NSString *)name muteX:(CGFloat)x {
    BloodPillButton *handle = [self button:PillChat frame:NSMakeRect(8, 8, x - 16, 36) identifier:@"voice.call.chat"];
    handle.toolTip = [NSString stringWithFormat:@"Drag to move. Click to open %@.", name];
    handle.accessibilityLabel = [NSString stringWithFormat:@"Return to chat with %@", name];
    handle.accessibilityHelp = handle.toolTip;
    [surface addSubview:handle];

    _mute = [self button:PillMute frame:NSMakeRect(x, 10, 32, 32) identifier:@"voice.call.mute"];
    [surface addSubview:_mute];
    BloodPillButton *end = [self button:PillEnd frame:NSMakeRect(x + 40, 10, 48, 32) identifier:@"voice.call.end"];
    end.image = _marks[3];
    end.contentTintColor = NSColor.whiteColor;
    end.toolTip = @"End call";
    end.accessibilityLabel = end.toolTip;
    [surface addSubview:end];
}
@end
