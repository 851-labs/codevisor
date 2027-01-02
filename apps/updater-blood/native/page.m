#import <AppKit/AppKit.h>
#include <libproc.h>
#include <signal.h>
#include <sys/types.h>

#include "text.h"

static const NSTimeInterval LookEvery = 0.05;
static const NSTimeInterval LongestWait = 120;
static const NSTimeInterval LongestEndOfOldApp = 20;
static const NSTimeInterval UntilNewWindowIsDrawn = 0.15;
static const CGFloat SmallestWindow = 200;

typedef enum { RowDone, RowBusy } RowState;

static NSTextField *label(NSString *words, NSFont *font, NSColor *color) {
    NSTextField *field = [NSTextField labelWithString:words];
    field.font = font;
    field.textColor = color;
    return field;
}

static NSView *indicator(RowState state) {
    if (state == RowBusy) {
        NSProgressIndicator *wheel = [NSProgressIndicator new];
        wheel.style = NSProgressIndicatorStyleSpinning;
        wheel.controlSize = NSControlSizeSmall;
        [wheel startAnimation:nil];
        return wheel;
    }
    NSImage *check = [NSImage imageWithSystemSymbolName:@"checkmark.circle.fill" accessibilityDescription:@"Done"];
    NSImageView *image = [NSImageView imageViewWithImage:check];
    image.contentTintColor = NSColor.systemGreenColor;
    image.symbolConfiguration = [NSImageSymbolConfiguration configurationWithPointSize:15 weight:NSFontWeightRegular];
    return image;
}

static NSView *row(NSString *name, RowState state) {
    NSView *sign = indicator(state);
    [sign.widthAnchor constraintEqualToConstant:18].active = YES;
    NSStackView *row = [NSStackView stackViewWithViews:@[ sign, label(name, [NSFont systemFontOfSize:13], NSColor.labelColor) ]];
    row.spacing = 10;
    [row.heightAnchor constraintEqualToConstant:22].active = YES;
    return row;
}

static NSView *card(bool isDark) {
    NSStackView *rows = [NSStackView stackViewWithViews:@[
        row(@"Downloading the update", RowDone), row(@"Preparing the update", RowDone),
        row(@"Stopping the server", RowDone), row(@"Installing and restarting", RowBusy)
    ]];
    rows.orientation = NSUserInterfaceLayoutOrientationVertical;
    rows.alignment = NSLayoutAttributeLeading;
    rows.spacing = 10;
    rows.edgeInsets = NSEdgeInsetsMake(16, 20, 16, 20);
    NSBox *box = [NSBox new];
    box.boxType = NSBoxCustom;
    box.titlePosition = NSNoTitle;
    box.cornerRadius = 22;
    box.borderWidth = 1;
    box.borderColor = NSColor.separatorColor;
    box.fillColor = isDark ? [NSColor colorWithWhite:1 alpha:0.1] : NSColor.controlBackgroundColor;
    box.contentViewMargins = NSZeroSize;
    rows.translatesAutoresizingMaskIntoConstraints = NO;
    [box addSubview:rows];
    [NSLayoutConstraint activateConstraints:@[
        [box.widthAnchor constraintEqualToConstant:440], [rows.topAnchor constraintEqualToAnchor:box.topAnchor],
        [rows.bottomAnchor constraintEqualToAnchor:box.bottomAnchor],
        [rows.leadingAnchor constraintEqualToAnchor:box.leadingAnchor],
        [rows.trailingAnchor constraintEqualToAnchor:box.trailingAnchor]
    ]];
    return box;
}

static NSWindow *page(NSRect frame, NSString *icon, bool isDark) {
    NSWindowStyleMask style = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable
        | NSWindowStyleMaskResizable | NSWindowStyleMaskFullSizeContentView;
    NSWindow *window = [[NSWindow alloc] initWithContentRect:frame styleMask:style backing:NSBackingStoreBuffered defer:NO];
    window.releasedWhenClosed = NO;
    window.title = @"Codevisor";
    window.titleVisibility = NSWindowTitleHidden;
    window.titlebarAppearsTransparent = YES;
    window.animationBehavior = NSWindowAnimationBehaviorNone;
    window.toolbar = [[NSToolbar alloc] initWithIdentifier:@"update"];
    window.toolbarStyle = NSWindowToolbarStyleUnified;
    window.titlebarSeparatorStyle = NSTitlebarSeparatorStyleNone;
    window.appearance = [NSAppearance appearanceNamed:isDark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua];
    NSImageView *sign = [NSImageView imageViewWithImage:[[NSImage alloc] initWithContentsOfFile:icon] ?: [NSImage new]];
    sign.imageScaling = NSImageScaleProportionallyUpOrDown;
    [sign.widthAnchor constraintEqualToConstant:72].active = YES;
    [sign.heightAnchor constraintEqualToConstant:72].active = YES;
    NSFont *large = [NSFont systemFontOfSize:17 weight:NSFontWeightSemibold];
    NSStackView *all = [NSStackView stackViewWithViews:@[ sign, label(@"Updating Codevisor", large, NSColor.labelColor), card(isDark) ]];
    all.orientation = NSUserInterfaceLayoutOrientationVertical;
    all.spacing = 22;
    all.translatesAutoresizingMaskIntoConstraints = NO;
    NSView *content = window.contentView;
    [content addSubview:all];
    [all.centerXAnchor constraintEqualToAnchor:content.centerXAnchor].active = YES;
    [all.centerYAnchor constraintEqualToAnchor:content.centerYAnchor].active = YES;
    [window setFrame:frame display:YES];
    return window;
}

static bool runs_in(pid_t process, NSString *app) {
    char path[PROC_PIDPATHINFO_MAXSIZE];
    return proc_pidpath(process, path, sizeof path) > 0 && [@(path) hasPrefix:[app stringByAppendingString:@"/"]];
}

static bool has_new_window(NSString *app, pid_t old) {
    CGWindowListOption shown = kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements;
    NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(shown, kCGNullWindowID));
    for (NSDictionary *window in windows) {
        pid_t owner = [window[(id)kCGWindowOwnerPID] intValue];
        CGRect bounds = CGRectZero;
        CGRectMakeWithDictionaryRepresentation((CFDictionaryRef)window[(id)kCGWindowBounds], &bounds);
        bool isLarge = bounds.size.width >= SmallestWindow && bounds.size.height >= SmallestWindow;
        if (owner != old && [window[(id)kCGWindowLayer] intValue] == 0 && isLarge && runs_in(owner, app)) return true;
    }
    return false;
}

static NSString *text_of(const uint8_t *bytes, size_t length) {
    return [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding] ?: @"";
}

int64_t codevisor_show_page(
    const uint8_t *frame_text, size_t frame_length, const uint8_t *app_text, size_t app_length, int64_t old,
    const uint8_t *icon_text, size_t icon_length, const uint8_t *look_text, size_t look_length
) {
    @autoreleasepool {
        NSRect frame = NSRectFromString(text_of(frame_text, frame_length));
        NSString *app = text_of(app_text, app_length);
        if (frame.size.width < SmallestWindow || frame.size.height < SmallestWindow) return -1;
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [NSApp finishLaunching];
        NSWindow *window = page(frame, text_of(icon_text, icon_length), [text_of(look_text, look_length) isEqual:@"dark"]);
        [window orderFrontRegardless];
        NSDate *begin = NSDate.date;
        while (window.isVisible && -begin.timeIntervalSinceNow < LongestWait) {
            NSDate *until = [NSDate dateWithTimeIntervalSinceNow:LookEvery];
            for (NSEvent *event; (event = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:until inMode:NSDefaultRunLoopMode dequeue:YES]);)
                [NSApp sendEvent:event];
            if (has_new_window(app, (pid_t)old)) {
                [NSThread sleepForTimeInterval:UntilNewWindowIsDrawn];
                break;
            }
            if (kill((pid_t)old, 0) == 0 && -begin.timeIntervalSinceNow > LongestEndOfOldApp) break;
        }
        [window orderOut:nil];
        return 0;
    }
}
