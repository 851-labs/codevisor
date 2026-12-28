#import "../native/SidebarMenu.m"
#include <assert.h>

static NSDictionary *row(NSString *title, NSNumber *parent) {
    return @{@"title":title, @"parent":parent, @"symbol":@"", @"shortcut":@"",
             @"enabled":@YES, @"divider":@NO, @"checked":@NO};
}

static NSMenu *makeMenu(CVSidebarMenuTarget *target, NSArray *items) {
    NSData *payload = [NSJSONSerialization dataWithJSONObject:items options:0 error:NULL];
    return sidebarMenu(payload, target);
}

static void verifySubmenuSelection(void) {
    CVSidebarMenuTarget *target = [CVSidebarMenuTarget new];
    NSMutableDictionary *choice = [row(@"Review ⌘W", @1) mutableCopy];
    choice[@"checked"] = @YES;
    choice[@"divider"] = @YES;
    NSMutableDictionary *remove = [row(@"Archive", @0) mutableCopy];
    remove[@"shortcut"] = @"⇧⌘A";
    remove[@"enabled"] = @NO;
    target.menu = makeMenu(target, @[row(@"Move to Section", @0), row(@"No Section", @1),
                                     choice, remove]);
    NSMenuItem *parent = [target.menu itemAtIndex:0];
    NSMenu *options = parent.submenu;
    NSMenuItem *disabled = [target.menu itemAtIndex:1];
    assert(options.numberOfItems == 3 && [options itemAtIndex:1].isSeparatorItem);
    assert(!disabled.enabled && [disabled.keyEquivalent isEqualToString:@"a"]);
    assert(disabled.keyEquivalentModifierMask == (NSEventModifierFlagCommand | NSEventModifierFlagShift));
    [target choose:disabled];
    [target choose:parent];
    assert(target.selection == 0);
    NSMenuItem *item = [options itemAtIndex:2];
    assert([item.title isEqualToString:@"Review ⌘W"] && !item.keyEquivalent.length);
    assert(item.state == NSControlStateValueOn);
    [target choose:item];
    assert(target.selection == 4);
    [target windowWillClose:nil];
    [target choose:[options itemAtIndex:0]];
    assert(target.selection == 4);
}

static void verifyInvalidTargets(void) {
    CVSidebarMenuTarget *target = [CVSidebarMenuTarget new];
    assert(!makeMenu(target, @[row(@"Loop", @1)]));
    assert(!makeMenu(target, @[row(@"Absent", @(-1))]));
    assert(!makeMenu(target, @[row(@"Parent", @0), row(@"Child", @1), row(@"Too deep", @2)]));
    NSMutableDictionary *invalid = [row(@"Close Tab", @0) mutableCopy];
    invalid[@"shortcut"] = @"⌘Q";
    assert(!makeMenu(target, @[invalid]));
    invalid[@"shortcut"] = @"⌘W";
    invalid[@"enabled"] = @1;
    assert(!makeMenu(target, @[invalid]));
}

int main(void) {
    @autoreleasepool {
        verifySubmenuSelection();
        verifyInvalidTargets();
    }
    return 0;
}
