#import "kit/voice_pill.m"
#include <assert.h>
#include <stdio.h>

@interface TestVoicePill : BloodVoicePill
@property(nonatomic, copy) NSArray *memory;
@property(nonatomic, copy) NSArray<NSValue *> *displays;
@end

@implementation TestVoicePill

- (NSArray *)savedAnchor { return self.memory; }
- (void)setSavedAnchor:(NSArray *)point { self.memory = point; }

- (NSArray<NSValue *> *)visibleFrames {
    if (self.displays) return self.displays;
    return @[[NSValue valueWithRect:NSMakeRect(-120, 30, 1000, 700)]];
}
@end

static NSArray *marks(void) {
    return @[@"R 6 6 12 12 4", @"O 12 12 8", @"M 3 3 L 21 21", @"B 4 6 16 10"];
}

static TestVoicePill *makePill(NSWindow *window) {
    return [[TestVoicePill alloc] initWithWindow:window name:@"Prawn" avatar:nil marks:marks()];
}

static NSView *findView(NSView *root, NSString *identifier) {
    if ([root.accessibilityIdentifier isEqual:identifier]) return root;
    for (NSView *child in root.subviews) {
        NSView *match = findView(child, identifier);
        if (match) return match;
    }
    return nil;
}

static NSButton *control(NSPanel *panel, NSString *identifier) {
    NSView *button = findView(panel.contentView, identifier);
    assert([button isKindOfClass:NSButton.class]);
    return (NSButton *)button;
}

static NSImageView *avatarOf(NSPanel *panel) {
    NSView *surface = findView(panel.contentView, @"voice.call.pill");
    for (NSView *view in surface.subviews) {
        if ([view isKindOfClass:NSImageView.class]) return (NSImageView *)view;
    }
    return nil;
}

static void testPanel(NSWindow *window) {
    TestVoicePill *pill = makePill(window);
    NSPanel *panel = pill.panel;
    assert([panel isKindOfClass:NSPanel.class]);
    assert(!panel.visible && !panel.canBecomeMainWindow && !panel.canBecomeKeyWindow);
    assert(panel.styleMask & NSWindowStyleMaskNonactivatingPanel);
    assert(!(panel.styleMask & NSWindowStyleMaskTitled));
    assert(panel.level == NSFloatingWindowLevel && !panel.hidesOnDeactivate);
    assert(panel.collectionBehavior & NSWindowCollectionBehaviorCanJoinAllSpaces);
    assert(panel.collectionBehavior & NSWindowCollectionBehaviorFullScreenAuxiliary);
    assert([panel.accessibilityTitle isEqual:@"Voice call"]);
    assert(avatarOf(panel).image.template);
    assert(![[TestVoicePill alloc] initWithWindow:window name:@"Bad" avatar:nil marks:@[]]);
    assert(![[TestVoicePill alloc] initWithWindow:window name:@"Bad" avatar:nil marks:(@[@"", @"", @"", @""])]);
    NSButton *chat = control(panel, @"voice.call.chat");
    NSButton *mute = control(panel, @"voice.call.mute");
    NSButton *end = control(panel, @"voice.call.end");
    assert([chat.accessibilityLabel containsString:@"Prawn"]);
    assert([chat.toolTip containsString:@"Drag"]);
    assert([end.accessibilityLabel isEqual:@"End call"]);
    assert(!mute.enabled && chat.enabled && end.enabled);
    assert(mute.image.template && end.image.template);
    assert(mute.image.representations.count == 2 && end.image.representations.count == 2);
    assert(NSMaxX(chat.frame) < NSMinX(mute.frame));
    assert(NSMaxX(mute.frame) < NSMinX(end.frame));
    [pill close];

    NSImage *avatar = [[NSImage alloc] initWithSize:NSMakeSize(36, 36)];
    NSString *name = [@"Bot" stringByPaddingToLength:512 withString:@"x" startingAtIndex:0];
    TestVoicePill *custom = [[TestVoicePill alloc] initWithWindow:window name:name avatar:avatar marks:marks()];
    assert(avatarOf(custom.panel).image == avatar);
    assert(NSWidth(custom.panel.frame) < 500);
    assert(!custom.panel.visible);
    [custom close];
}

static void testLevels(NSWindow *window) {
    TestVoicePill *pill = makePill(window);
    NSView *surface = findView(pill.panel.contentView, @"voice.call.pill");
    NSTextField *status = (NSTextField *)findView(surface, @"voice.call.status");
    NSButton *mute = control(pill.panel, @"voice.call.mute");
    NSMutableArray<BloodPillBar *> *bars = [NSMutableArray array];
    for (NSView *view in surface.subviews) {
        if ([view isKindOfClass:BloodPillBar.class]) [bars addObject:(BloodPillBar *)view];
    }
    assert(bars.count == 5);
    BloodPillBar *peak = bars[2];
    assert([status.stringValue isEqual:@"Connecting"]);
    assert(NSHeight(peak.frame) == 3);

    [pill updateLive:YES muted:NO elapsed:5 local:250 remote:9];
    assert([status.stringValue isEqual:@"Listening · 0:05"]);
    assert(mute.enabled && [mute.accessibilityLabel isEqual:@"Mute"]);
    assert(fabs(NSHeight(peak.frame) - 16.5) < 0.001);
    assert(NSHeight(bars[0].frame) < NSHeight(bars[1].frame));
    assert(NSHeight(bars[1].frame) < NSHeight(peak.frame));
    assert(NSHeight(bars[4].frame) < NSHeight(bars[3].frame));
    assert([peak.tint isEqual:NSColor.controlAccentColor]);

    [pill updateLive:YES muted:YES elapsed:65 local:1000 remote:0];
    assert([status.stringValue isEqual:@"Muted · 1:05"]);
    assert([mute.accessibilityLabel isEqual:@"Unmute"]);
    assert(NSHeight(peak.frame) == 3);
    [pill updateLive:YES muted:YES elapsed:3601 local:1000 remote:10];
    assert([status.stringValue isEqual:@"Speaking · 1:00:01"]);
    assert(fabs(NSHeight(peak.frame) - 5.7) < 0.001);
    assert([peak.tint isEqual:NSColor.systemOrangeColor]);

    for (int i = 0; i < 5; i++) {
        [pill updateLive:YES muted:NO elapsed:3602 local:1000 remote:0];
        assert([status.stringValue isEqual:@"Speaking · 1:00:02"]);
        assert(NSHeight(peak.frame) == 3);
    }
    [pill updateLive:YES muted:NO elapsed:3603 local:UINT32_MAX remote:0];
    assert([status.stringValue isEqual:@"Listening · 1:00:03"]);
    assert(NSHeight(peak.frame) == 18);

    [pill updateLive:YES muted:NO elapsed:3604 local:0 remote:UINT32_MAX];
    assert(NSHeight(peak.frame) == 18);
    [pill updateLive:NO muted:NO elapsed:99 local:1000 remote:1000];
    assert([status.stringValue isEqual:@"Connecting"] && !mute.enabled);
    assert(NSHeight(peak.frame) == 3);
    [pill updateLive:YES muted:NO elapsed:0 local:0 remote:0];
    assert([status.stringValue isEqual:@"Listening · 0:00"]);
    assert(!pill.panel.visible && [pill takeAction] == 0);
    [pill close];
}

static void press(NSButton *button) {
    [button sendAction:button.action to:button.target];
}

static void testActions(NSWindow *window) {
    TestVoicePill *pill = makePill(window);
    NSButton *mute = control(pill.panel, @"voice.call.mute");
    NSButton *end = control(pill.panel, @"voice.call.end");
    NSButton *chat = control(pill.panel, @"voice.call.chat");
    press(mute);
    assert([pill takeAction] == 0);
    press(end);
    assert([pill takeAction] == 2 && [pill takeAction] == 0);

    [pill updateLive:YES muted:NO elapsed:2 local:0 remote:0];
    press(mute);
    press(chat);
    assert([mute.accessibilityLabel isEqual:@"Mute"]);
    assert([pill takeAction] == 1);
    assert([pill takeAction] == 3);
    assert([pill takeAction] == 0);

    press(chat);
    press(mute);
    press(end);
    press(mute);
    press(end);
    press(chat);
    assert([pill takeAction] == 2);
    assert([pill takeAction] == 0);
    assert(pill.panel && !pill.panel.visible);
    press(chat);
    [pill close];
    [pill close];
    press(end);
    assert(!pill.panel && [pill takeAction] == 0);
}

static NSEvent *mouse(NSEventType type, NSPoint location) {
    return [NSEvent mouseEventWithType:type location:location modifierFlags:0 timestamp:1
        windowNumber:0 context:nil eventNumber:1 clickCount:1 pressure:1];
}

static void testDrag(NSWindow *window) {
    TestVoicePill *pill = makePill(window);
    NSPoint home = [pill startingAnchor];
    assert(home.x == NSMidX(window.frame) && home.y == NSMinY(window.frame) + 40);
    [pill placeAt:home];
    NSPanel *panel = pill.panel;
    NSButton *chat = control(panel, @"voice.call.chat");
    NSRect start = panel.frame;
    NSPoint grab = [chat convertPoint:NSMakePoint(20, 18) toView:nil];
    [chat mouseDown:mouse(NSEventTypeLeftMouseDown, grab)];
    [chat mouseUp:mouse(NSEventTypeLeftMouseUp, NSMakePoint(grab.x + 3, grab.y - 3))];
    assert([pill takeAction] == 3 && !pill.memory);
    assert(NSEqualRects(start, panel.frame));

    [chat mouseDown:mouse(NSEventTypeLeftMouseDown, grab)];
    [chat mouseDragged:mouse(NSEventTypeLeftMouseDragged, NSMakePoint(grab.x + 4, grab.y))];
    assert(NSMinX(panel.frame) == NSMinX(start) + 4);
    assert(!pill.memory);
    [chat mouseUp:mouse(NSEventTypeLeftMouseUp, grab)];
    assert([pill takeAction] == 0 && pill.memory.count == 2);
    [chat mouseUp:mouse(NSEventTypeLeftMouseUp, grab)];
    assert([pill takeAction] == 0);
    TestVoicePill *restored = makePill(window);
    restored.memory = pill.memory;
    [restored placeAt:[restored startingAnchor]];
    assert(NSEqualRects(restored.panel.frame, panel.frame));

    [chat mouseDown:mouse(NSEventTypeLeftMouseDown, grab)];
    [chat mouseUp:mouse(NSEventTypeLeftMouseUp, NSMakePoint(-5000, 5000))];
    assert([pill takeAction] == 0);
    assert(NSMinX(panel.frame) == -120 && NSMaxY(panel.frame) == 730);
    assert(NSEqualPoints([pill startingAnchor], NSMakePoint(NSMidX(panel.frame), NSMinY(panel.frame))));
    restored.memory = @[@5000, @(-5000)];
    [restored placeAt:[restored startingAnchor]];
    assert(NSMaxX(restored.panel.frame) == 880 && NSMinY(restored.panel.frame) == 30);
    restored.memory = @[@"invalid", @3];
    assert(NSEqualPoints([restored startingAnchor], home));
    restored.memory = @[@(NAN), @3];
    assert(NSEqualPoints([restored startingAnchor], home));
    assert(!panel.visible && !restored.panel.visible);
    [pill close];
    [restored close];
}

static void testDisplayChange(NSWindow *window) {
    TestVoicePill *pill = makePill(window);
    NSRect left = NSMakeRect(-1100, -100, 1000, 800);
    NSRect right = NSMakeRect(0, 0, 900, 640);
    pill.displays = @[[NSValue valueWithRect:right], [NSValue valueWithRect:left]];
    [pill placeAt:NSMakePoint(-600, 120)];
    assert(NSContainsRect(left, pill.panel.frame));
    [pill placeAt:NSMakePoint(-80, 750)];
    assert(NSMaxX(pill.panel.frame) == -100 && NSMaxY(pill.panel.frame) == 700);
    [pill rememberAnchor];
    pill.displays = @[[NSValue valueWithRect:right]];
    [pill placeAt:[pill startingAnchor]];
    assert(NSMinX(pill.panel.frame) == 0 && NSMaxY(pill.panel.frame) == 640);
    assert(!pill.panel.visible);
    [pill close];
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(50, 50, 700, 480)
            styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:YES];
        testPanel(window);
        testLevels(window);
        testActions(window);
        testDrag(window);
        testDisplayChange(window);
        assert(!window.visible);
        puts("Voice pill controls passed");
    }
    return 0;
}
