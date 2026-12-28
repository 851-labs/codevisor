#import "../native_sidebar_menu.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void expect(BOOL passed, NSString *message) {
    if (passed) return;
    fprintf(stderr, "%s\n", message.UTF8String);
    exit(EXIT_FAILURE);
}

static NSData *json(id value) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:value options:0 error:NULL];
    expect(data != nil, @"Could not encode the menu fixture");
    return data;
}

static NSDictionary *row(NSDictionary *fields) {
    NSMutableDictionary *item = [@{
        @"title": @"Item", @"symbol": @"xmark", @"path": @"", @"shortcut": @"",
        @"divider": @NO, @"enabled": @YES, @"checked": @NO, @"parent": @0
    } mutableCopy];
    [item addEntriesFromDictionary:fields];
    return item;
}

static BOOL hasVisibleShape(NSBitmapImageRep *bitmap) {
    BOOL ink = NO;
    BOOL clear = NO;
    for (NSInteger y = 0; y < bitmap.pixelsHigh; y++) {
        for (NSInteger x = 0; x < bitmap.pixelsWide; x++) {
            if ([bitmap colorAtX:x y:y].alphaComponent > 0) ink = YES;
            else clear = YES;
            if (ink && clear) return YES;
        }
    }
    return NO;
}

static void expectIcon(NSImage *image, NSInteger points, NSString *name) {
    NSString *label = [NSString stringWithFormat:@"%@ at %ld pt", name, (long)points];
    NSSize size = NSMakeSize(points, points);
    expect(image.isTemplate && NSEqualSizes(image.size, size),
        [@"Missing or incorrect template: " stringByAppendingString:label]);
    expect(image.representations.count == 2, [@"Expected two bitmaps: " stringByAppendingString:label]);

    NSMutableIndexSet *widths = [NSMutableIndexSet indexSet];
    for (NSBitmapImageRep *bitmap in image.representations) {
        expect([bitmap isKindOfClass:NSBitmapImageRep.class] && bitmap.hasAlpha, label);
        expect(NSEqualSizes(bitmap.size, size) && bitmap.pixelsWide == bitmap.pixelsHigh, label);
        expect(hasVisibleShape(bitmap), [@"Empty or solid bitmap: " stringByAppendingString:label]);
        [widths addIndex:bitmap.pixelsWide];
    }
    expect([widths containsIndex:points] && [widths containsIndex:points * 2], label);
}

static void verifyCatalog(NSDictionary<NSString *, NSString *> *catalog) {
    expect(catalog.count > 0, @"Missing mark catalog");
    for (NSString *name in catalog) {
        @autoreleasepool {
            NSString *path = catalog[name];
            NSDictionary *mark = row(@{@"symbol": name, @"path": path});
            NSMenu *menu = sidebarMenu(json(@[mark]), nil);
            expect(menu.numberOfItems == 1, name);
            expectIcon([menu itemAtIndex:0].image, 15, name);

            NSData *bytes = [path dataUsingEncoding:NSUTF8StringEncoding];
            expectIcon(nativeMarkImage(bytes.bytes, bytes.length, 18), 18, name);
        }
    }
}

static void verifyCustomPath(NSImage *image) {
    expectIcon(image, 15, @"Custom path");
    for (NSBitmapImageRep *bitmap in image.representations) {
        NSInteger width = bitmap.pixelsWide;
        NSInteger y = bitmap.pixelsHigh / 2;
        CGFloat left = [bitmap colorAtX:width / 5 y:y].alphaComponent;
        expect(fabs(left - 0.75) < 0.01, @"The accent block should be translucent");
        expect([bitmap colorAtX:width / 2 y:y].alphaComponent == 0, @"Expected a gap between blocks");
        expect([bitmap colorAtX:width * 4 / 5 y:y].alphaComponent == 1, @"The primary block should be opaque");
    }
}

static void expectShortcut(NSMenuItem *item, NSString *key, NSEventModifierFlags flags) {
    expect([item.keyEquivalent isEqualToString:key], [@"Wrong key for " stringByAppendingString:item.title]);
    expect(item.keyEquivalentModifierMask == flags, [@"Wrong modifiers for " stringByAppendingString:item.title]);
}

static void verifySelections(CVSidebarMenuTarget *target, NSMenuItem *parent, NSMenuItem *archive) {
    NSMenu *submenu = parent.submenu;
    expect(submenu.numberOfItems == 3 && !submenu.autoenablesItems, @"Missing destination submenu");
    NSMenuItem *current = [submenu itemAtIndex:0];
    NSMenuItem *divider = [submenu itemAtIndex:1];
    NSMenuItem *disabled = [submenu itemAtIndex:2];
    expect([current.title isEqualToString:@"Notes 🌿"], @"The submenu lost its Unicode title");
    expectShortcut(current, @"", 0);
    expect(current.state == NSControlStateValueOn && disabled.state == NSControlStateValueOff, @"Checkmarks");
    expect(divider.isSeparatorItem && !disabled.isEnabled, @"Expected a divider before the disabled row");
    expect(parent.target != target && disabled.target != target, @"Only enabled leaves can send actions");
    expect(current.target == target && current.action == @selector(choose:), @"Missing submenu action");

    [target choose:parent];
    [target choose:divider];
    [target choose:disabled];
    parent.enabled = NO;
    [target choose:current];
    expect(target.selection == 0, @"An ineligible item selected a row");

    parent.enabled = YES;
    [target choose:current];
    expect(target.selection == 6, @"The submenu selection must use the original row index");
    [target choose:archive];
    expect(target.selection == 5, @"Separators must not change the archive selection");
    target.closed = YES;
    [target choose:current];
    expect(target.selection == 5, @"A closed menu accepted a selection");
}

static void verifySidebar(void) {
    NSArray *rows = @[
        row(@{@"title": @"Close Tab", @"shortcut": @"⌘W", @"path": @"A B 2 8 6 8 P B 16 8 6 8"}),
        row(@{@"title": @"Move to Section", @"divider": @YES}),
        row(@{@"title": @"New Tab", @"shortcut": @"⌘T"}),
        row(@{@"title": @"Archive", @"shortcut": @"⇧⌘A", @"divider": @YES}),
        row(@{@"title": @"Notes 🌿", @"parent": @2, @"checked": @YES}),
        row(@{@"title": @"New Section…", @"parent": @2, @"divider": @YES, @"enabled": @NO})
    ];
    CVSidebarMenuTarget *target = [CVSidebarMenuTarget new];
    target.menu = sidebarMenu(json(rows), target);
    NSMenu *menu = target.menu;
    expect(menu.numberOfItems == 6 && !menu.autoenablesItems, @"Expected four roots and two dividers");
    expect([menu itemAtIndex:1].isSeparatorItem && [menu itemAtIndex:4].isSeparatorItem, @"Root dividers");

    NSMenuItem *close = [menu itemAtIndex:0];
    NSMenuItem *parent = [menu itemAtIndex:2];
    NSMenuItem *archive = [menu itemAtIndex:5];
    expectShortcut(close, @"w", NSEventModifierFlagCommand);
    expectShortcut([menu itemAtIndex:3], @"t", NSEventModifierFlagCommand);
    expectShortcut(archive, @"a", NSEventModifierFlagCommand | NSEventModifierFlagShift);
    expect(archive.target == target && archive.action == @selector(choose:), @"Missing archive action");
    verifyCustomPath(close.image);
    verifySelections(target, parent, archive);
}

static void verifyRejectedPaths(void) {
    expect(nativeMarkImage(NULL, 1, 15) == nil, @"Accepted a missing stroke buffer");
    NSString *dot = @"D 12 8 2";
    NSString *prefix = [@"" stringByPaddingToLength:1024 - dot.length withString:@"P " startingAtIndex:0];
    NSData *limit = [[prefix stringByAppendingString:dot] dataUsingEncoding:NSUTF8StringEncoding];
    expectIcon(nativeMarkImage(limit.bytes, limit.length, 15), 15, @"1024-byte path");

    NSArray *paths = @[
        @"", @"M 12 12", @"W 2 A P", @"B 24 24 4 4",
        @"L 8 8 D 12 12 3", @"Q 1 2 3 4 D 12 12 3", @"Z D 12 12 3",
        @"W 0.9 D 12 12 3", @"W 5.1 D 12 12 3", @"M 0 0 L 24.1 12",
        @"D 12 12 3 X", @"D 12 12 3 M 1", @"D 12 12 3 ", @"D 12  12 3",
        @"D .5 12 3", @"D 12 12 3.", @"D 12 12 3.45", [prefix stringByAppendingString:@"D 12 12 2"]
    ];
    for (NSString *path in paths) {
        CVSidebarMenuTarget *target = [CVSidebarMenuTarget new];
        target.menu = sidebarMenu(json(@[row(@{@"path": path})]), target);
        expect(target.menu.numberOfItems == 1, @"An invalid path discarded its menu row");
        NSMenuItem *item = [target.menu itemAtIndex:0];
        expect(item.image == nil, [@"Unexpected image for path: " stringByAppendingString:path]);
        [target choose:item];
        expect(target.selection == 2, @"An invalid path disabled its menu action");
    }
}

static void verifyRejectedMenus(void) {
    NSDictionary *valid = row(@{});
    NSMutableDictionary *missing = [valid mutableCopy];
    [missing removeObjectForKey:@"path"];
    NSArray *invalid = @[
        valid, @[], @[NSNull.null], @[missing], @[row(@{@"extra": @0})],
        @[row(@{@"title": @1})], @[row(@{@"symbol": NSNull.null})], @[row(@{@"path": @0})],
        @[valid, row(@{@"shortcut": @"⌘A"})], @[row(@{@"shortcut": @NO})],
        @[row(@{@"divider": @1})], @[row(@{@"checked": @0})], @[row(@{@"enabled": @"true"})],
        @[row(@{@"parent": @NO})], @[row(@{@"parent": @0.5})], @[row(@{@"parent": @(-1)})],
        @[row(@{@"parent": @1})], @[row(@{@"parent": @2}), valid],
        @[valid, row(@{@"parent": @1}), row(@{@"parent": @2})]
    ];
    for (id payload in invalid) {
        expect(sidebarMenu(json(payload), nil) == nil, [NSString stringWithFormat:@"Accepted invalid menu %@", payload]);
    }

    NSString *text = [[NSString alloc] initWithData:json(@[valid]) encoding:NSUTF8StringEncoding];
    expect(sidebarMenu([text dataUsingEncoding:NSUTF16StringEncoding], nil) == nil, @"Accepted non-UTF-8 JSON");
    expect(sidebarMenu([@"[" dataUsingEncoding:NSUTF8StringEncoding], nil) == nil, @"Accepted truncated JSON");
    expect(sidebarMenu(NSData.data, nil) == nil, @"Accepted empty data");
}

static void verifyMenuLimits(void) {
    NSMutableArray *rows = [NSMutableArray array];
    NSDictionary *item = row(@{});
    for (NSUInteger index = 0; index < 256; index++) [rows addObject:item];
    NSMenu *menu = sidebarMenu(json(rows), nil);
    expect(menu.numberOfItems == 256 && [menu itemAtIndex:255].tag == 257, @"Lost the last legal row");
    [rows addObject:item];
    expect(sidebarMenu(json(rows), nil) == nil, @"Accepted 257 rows");

    const NSUInteger maxBytes = 256 * 1024;
    NSMutableData *data = [json(@[item]) mutableCopy];
    NSUInteger length = data.length;
    data.length = maxBytes + 1;
    memset((uint8_t *)data.mutableBytes + length, ' ', data.length - length);
    expect(sidebarMenu(data, nil) == nil, @"Accepted more than 256 KiB of JSON");
    data.length = maxBytes;
    expect(sidebarMenu(data, nil).numberOfItems == 1, @"Rejected exactly 256 KiB of JSON");
}

int main(void) {
    @autoreleasepool {
        NSData *input = [NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];
        NSDictionary *catalog = [NSJSONSerialization JSONObjectWithData:input options:0 error:NULL];
        verifyCatalog(catalog);
        verifySidebar();
        verifyRejectedPaths();
        verifyRejectedMenus();
        verifyMenuLimits();
    }
    return EXIT_SUCCESS;
}
