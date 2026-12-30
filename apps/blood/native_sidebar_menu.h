#import "native_marks.h"
#include <math.h>
#include <stdint.h>

static const NSUInteger sidebarByteLimit = 256 * 1024;
static const NSUInteger sidebarRowLimit = 256;
static const NSUInteger sidebarFieldCount = 8;
static const NSInteger sidebarFirstTag = 2;
static NSString *const sidebarMenuIdentifier = @"codevisor.sidebar.menu";

static NSMenu *sidebarMenu(NSData *data, id target);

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
    if (![row[@"path"] isKindOfClass:NSString.class]) return NO;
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
    if ([row[@"shortcut"] isEqualToString:@"⌥⌘C"]) item.keyEquivalentModifierMask |= NSEventModifierFlagOption;
    if (target && item.isEnabled) {
        item.target = target;
        item.action = @selector(choose:);
    }

    NSData *path = [row[@"path"] dataUsingEncoding:NSUTF8StringEncoding];
    item.image = nativeMarkImage(path.bytes, path.length, 15);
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

    NSDictionary *keys = @{@"": @"", @"⌘W": @"w", @"⌘T": @"t", @"⇧⌘A": @"a", @"⌘C": @"c", @"⌥⌘C": @"c", @"⌘⌫": @"\x7f"};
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
