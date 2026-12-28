#import <AppKit/AppKit.h>
#include <math.h>
#include <stdint.h>

static const NSUInteger sidebarByteLimit = 256 * 1024;
static const NSUInteger sidebarRowLimit = 256;
static const NSUInteger sidebarFieldCount = 7;
static const NSInteger sidebarFirstTag = 2;
static NSString *const sidebarMenuIdentifier = @"codevisor.sidebar.menu";

static NSMenu *sidebarMenu(NSData *data, id target);
static uint64_t presentSidebarMenu(NSView *view, NSPoint click, NSData *data);

uint64_t codevisor_sidebar_menu(void *view, double x, double y, const uint8_t *bytes, uint64_t length) {
    @try {
        @autoreleasepool {
            if (!view || !bytes || !length || length > sidebarByteLimit) return 0;
            if (!isfinite(x) || !isfinite(y) || !NSThread.isMainThread || !NSApp) return 0;

            __attribute__((objc_precise_lifetime)) NSView *host = (__bridge NSView *)view;
            if (![host isKindOfClass:NSView.class]) return 0;
            NSData *data = [NSData dataWithBytes:bytes length:length];
            return presentSidebarMenu(host, NSMakePoint(x, y), data);
        }
    } @catch (NSException *exception) {
        return 0;
    }
}

@interface CVSidebarMenuTarget : NSObject
@property(nonatomic, strong) NSMenu *menu;
@property(nonatomic) uint64_t selection;
@property(nonatomic) BOOL closed;
@end

@implementation CVSidebarMenuTarget

- (void)choose:(NSMenuItem *)item {
    if (_closed || item.target != self || !item.isEnabled || item.hasSubmenu || item.isSeparatorItem) return;
    if (item.menu != _menu && (item.parentItem.menu != _menu || !item.parentItem.isEnabled)) return;
    if (item.tag < sidebarFirstTag || item.tag >= sidebarFirstTag + (NSInteger)sidebarRowLimit) return;
    _selection = (uint64_t)item.tag;
}

- (void)windowWillClose:(NSNotification *)notification {
    _closed = YES;
    [_menu cancelTrackingWithoutAnimation];
}

@end

static BOOL sidebarHostAvailable(NSView *view, NSWindow *window) {
    if (!window.isVisible || window.isMiniaturized || window.windowNumber <= 0) return NO;
    if (window.attachedSheet || window.alphaValue <= 0 || view.window != window) return NO;
    if (view.isHiddenOrHasHiddenAncestor || view.alphaValue <= 0 || NSIsEmptyRect(view.visibleRect)) return NO;
    NSView *content = window.contentView;
    return content && (view == content || [view isDescendantOf:content]);
}

static NSEvent *sidebarClick(NSView *view, NSPoint click) {
    NSRect bounds = view.bounds;
    CGFloat y = view.isFlipped ? NSMinY(bounds) + click.y : NSMaxY(bounds) - click.y;
    NSPoint point = NSMakePoint(NSMinX(bounds) + click.x, y);
    if (!NSMouseInRect(point, view.visibleRect, view.isFlipped)) return nil;

    NSPoint location = [view convertPoint:point toView:nil];
    if (!isfinite(location.x) || !isfinite(location.y)) return nil;
    return [NSEvent mouseEventWithType:NSEventTypeRightMouseDown location:location modifierFlags:0
        timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:view.window.windowNumber
        context:nil eventNumber:0 clickCount:1 pressure:1];
}

static uint64_t presentSidebarMenu(NSView *view, NSPoint click, NSData *data) {
    __attribute__((objc_precise_lifetime)) NSWindow *window = view.window;
    if (!sidebarHostAvailable(view, window)) return 0;
    NSEvent *event = sidebarClick(view, click);
    if (!event) return 0;

    __attribute__((objc_precise_lifetime)) CVSidebarMenuTarget *target = [CVSidebarMenuTarget new];
    target.menu = sidebarMenu(data, target);
    if (!target.menu) return 0;
    target.menu.appearance = view.effectiveAppearance;
    target.menu.userInterfaceLayoutDirection = view.userInterfaceLayoutDirection;

    BOOL hadFocus = window.isKeyWindow;
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    [center addObserver:target selector:@selector(windowWillClose:) name:NSWindowWillCloseNotification object:window];
    @try {
        [NSMenu popUpContextMenu:target.menu withEvent:event forView:view];
    } @catch (NSException *exception) {
        if (target.closed) return 1;
        @throw;
    } @finally {
        [center removeObserver:target name:NSWindowWillCloseNotification object:window];
    }
    if (target.closed || (hadFocus && !window.isKeyWindow) || !sidebarHostAvailable(view, window)) return 1;
    return target.selection ?: 1;
}

static BOOL sidebarBoolean(id value) {
    return value == (__bridge id)kCFBooleanTrue || value == (__bridge id)kCFBooleanFalse;
}

static BOOL sidebarRowValid(NSDictionary *row, NSDictionary *keys) {
    if (![row isKindOfClass:NSDictionary.class] || row.count != sidebarFieldCount) return NO;
    if (![row[@"title"] isKindOfClass:NSString.class] || ![row[@"symbol"] isKindOfClass:NSString.class]) return NO;
    if (![row[@"shortcut"] isKindOfClass:NSString.class] || !keys[row[@"shortcut"]]) return NO;
    if (!sidebarBoolean(row[@"divider"]) || !sidebarBoolean(row[@"enabled"]) || !sidebarBoolean(row[@"checked"])) return NO;

    NSNumber *parent = row[@"parent"];
    if (![parent isKindOfClass:NSNumber.class] || sidebarBoolean(parent)) return NO;
    return !CFNumberIsFloatType((__bridge CFNumberRef)parent) && parent.longLongValue >= 0;
}

static NSIndexSet *sidebarParents(NSArray<NSDictionary *> *rows, NSDictionary *keys) {
    NSMutableIndexSet *parents = [NSMutableIndexSet indexSet];
    for (NSUInteger index = 0; index < rows.count; index++) {
        NSDictionary *row = rows[index];
        if (!sidebarRowValid(row, keys)) return nil;
        uint64_t parent = [row[@"parent"] unsignedLongLongValue];
        if (!parent) continue;
        if (parent > index || [rows[parent - 1][@"parent"] unsignedLongLongValue] != 0) return nil;
        [parents addIndex:parent - 1];
    }
    return parents;
}

static void sidebarGitNode(NSBezierPath *path, CGFloat x, CGFloat y) {
    const CGFloat radius = 2.5;
    [path appendBezierPathWithOvalInRect:NSMakeRect(x - radius, y - radius, 2 * radius, 2 * radius)];
}

static void sidebarGitStem(NSBezierPath *path, CGFloat x) {
    sidebarGitNode(path, x, 4.75);
    sidebarGitNode(path, x, 19.25);
    [path moveToPoint:NSMakePoint(x, 7.25)];
    [path lineToPoint:NSMakePoint(x, 16.75)];
}

static void sidebarGitBranch(NSBezierPath *path) {
    sidebarGitStem(path, 5.75);
    sidebarGitNode(path, 18.25, 4.75);
    [path moveToPoint:NSMakePoint(18.25, 7.25)];
    [path lineToPoint:NSMakePoint(18.25, 8.75)];
    [path appendBezierPathWithArcFromPoint:NSMakePoint(18.25, 11.75) toPoint:NSMakePoint(15.25, 11.75) radius:3];
    [path lineToPoint:NSMakePoint(8.25, 11.75)];
    [path appendBezierPathWithArcFromPoint:NSMakePoint(5.75, 11.75) toPoint:NSMakePoint(5.75, 14.25) radius:2.5];
}

static void sidebarGitPullRequest(NSBezierPath *path) {
    sidebarGitStem(path, 4.75);
    sidebarGitNode(path, 19.25, 19.25);
    [path moveToPoint:NSMakePoint(19.25, 16.75)];
    [path lineToPoint:NSMakePoint(19.25, 7.75)];
    [path appendBezierPathWithArcFromPoint:NSMakePoint(19.25, 4.75) toPoint:NSMakePoint(16.25, 4.75) radius:3];
    [path lineToPoint:NSMakePoint(10.375, 4.75)];
    [path moveToPoint:NSMakePoint(12.875, 2.25)];
    [path lineToPoint:NSMakePoint(10.375, 4.75)];
    [path lineToPoint:NSMakePoint(12.875, 7.25)];
}

static NSImage *sidebarGitImage(void (*draw)(NSBezierPath *)) {
    NSImage *image = [NSImage imageWithSize:NSMakeSize(15, 15) flipped:YES drawingHandler:^BOOL(NSRect rect) {
        NSBezierPath *path = [NSBezierPath bezierPath];
        draw(path);
        CGFloat scale = NSWidth(rect) / 24;
        NSAffineTransform *transform = [NSAffineTransform transform];
        [transform translateXBy:NSMinX(rect) yBy:NSMinY(rect)];
        [transform scaleBy:scale];
        [path transformUsingAffineTransform:transform];
        path.lineWidth = 1.75 * scale;
        path.lineCapStyle = NSLineCapStyleRound;
        path.lineJoinStyle = NSLineJoinStyleRound;
        [NSColor.blackColor setStroke];
        [path stroke];
        return YES;
    }];
    image.template = YES;
    return image;
}

static NSImage *sidebarImage(NSString *symbol) {
    if (!symbol.length) return nil;
    if ([symbol isEqualToString:@"git-branch"]) return sidebarGitImage(sidebarGitBranch);
    if ([symbol isEqualToString:@"git-pull-request"]) return sidebarGitImage(sidebarGitPullRequest);
    if (@available(macOS 11.0, *)) {
        NSImage *image = [NSImage imageWithSystemSymbolName:symbol accessibilityDescription:nil];
        if (image) return image;
        return [NSImage imageWithSystemSymbolName:@"questionmark.circle" accessibilityDescription:nil];
    }
    return nil;
}

static NSMenu *sidebarNewMenu(NSString *title, NSString *identifier) {
    NSMenu *menu = [[NSMenu alloc] initWithTitle:title];
    menu.identifier = identifier;
    menu.accessibilityIdentifier = identifier;
    menu.autoenablesItems = NO;
    menu.allowsContextMenuPlugIns = NO;
#if defined(__MAC_15_2)
    if (@available(macOS 15.2, *)) menu.automaticallyInsertsWritingToolsItems = NO;
#endif
    return menu;
}

static NSMenuItem *sidebarItem(NSDictionary *row, NSUInteger index, NSString *key, id target) {
    NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:row[@"title"] action:NULL keyEquivalent:key];
    item.tag = sidebarFirstTag + (NSInteger)index;
    item.identifier = [NSString stringWithFormat:@"%@.%lu", sidebarMenuIdentifier, (unsigned long)index];
    item.accessibilityIdentifier = item.identifier;
    item.enabled = [row[@"enabled"] boolValue];
    item.state = [row[@"checked"] boolValue] ? NSControlStateValueOn : NSControlStateValueOff;
    item.keyEquivalentModifierMask = key.length ? NSEventModifierFlagCommand : 0;
    if ([key isEqualToString:@"a"]) item.keyEquivalentModifierMask |= NSEventModifierFlagShift;
    if (target && item.isEnabled) {
        item.target = target;
        item.action = @selector(choose:);
    }

    item.image = sidebarImage(row[@"symbol"]);
#if defined(__MAC_27_0)
    if (@available(macOS 27.0, *)) item.preferredImageVisibility = NSMenuItemImageVisibilityVisible;
#endif
    return item;
}

static NSMenu *sidebarMenu(NSData *data, id target) {
    if (!NSThread.isMainThread || ![data isKindOfClass:NSData.class]) return nil;
    if (!data.length || data.length > sidebarByteLimit) return nil;
    if (![[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]) return nil;
    NSArray<NSDictionary *> *rows = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    if (![rows isKindOfClass:NSArray.class] || !rows.count || rows.count > sidebarRowLimit) return nil;

    NSDictionary *keys = @{@"": @"", @"⌘W": @"w", @"⌘T": @"t", @"⇧⌘A": @"a"};
    NSIndexSet *parents = sidebarParents(rows, keys);
    if (!parents) return nil;

    NSMenu *menu = sidebarNewMenu(@"Sidebar", sidebarMenuIdentifier);
    NSMutableDictionary<NSNumber *, NSMenu *> *menus = [NSMutableDictionary dictionaryWithObject:menu forKey:@0];
    for (NSUInteger index = 0; index < rows.count; index++) {
        NSDictionary *row = rows[index];
        NSMenu *destination = menus[row[@"parent"]];
        if ([row[@"divider"] boolValue]) [destination addItem:NSMenuItem.separatorItem];

        BOOL submenu = [parents containsIndex:index];
        NSMenuItem *item = sidebarItem(row, index, keys[row[@"shortcut"]], submenu ? nil : target);
        if (submenu) {
            item.submenu = sidebarNewMenu(item.title, [item.identifier stringByAppendingString:@".submenu"]);
            menus[@(index + 1)] = item.submenu;
        }
        [destination addItem:item];
    }
    return menu;
}
