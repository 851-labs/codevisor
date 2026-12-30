#import <Foundation/Foundation.h>

static inline BOOL BloodDeviceID(id value) {
    if (![value isKindOfClass:NSString.class] || ![value length] || [value length] > 200) return NO;
    NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:
        @"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-"];
    return [value rangeOfCharacterFromSet:allowed.invertedSet].location == NSNotFound;
}

static inline BOOL BloodMachinePatch(id changes) {
    if (![changes isKindOfClass:NSDictionary.class] || [changes count] == 0 || [changes count] > 2) return NO;
    NSString *name = changes[@"name"];
    NSString *icon = changes[@"icon"];
    if (name && (![name isKindOfClass:NSString.class] || !name.length || name.length > 120 ||
        ![name isEqual:[name stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet]] ||
        [name rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound)) return NO;
    if (icon && ![@[@"laptopcomputer", @"desktopcomputer", @"macmini", @"macstudio", @"macpro.gen3",
        @"pc", @"server.rack", @"externaldrive.connected.to.line.below", @"cpu", @"cloud", @"globe",
        @"terminal", @"house", @"building.2", @"flask"] containsObject:icon]) return NO;
    return [changes count] == (name ? 1u : 0u) + (icon ? 1u : 0u);
}
