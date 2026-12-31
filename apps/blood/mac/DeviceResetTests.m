#import <AppKit/AppKit.h>
#import "CloudIdentity.h"
#import "../notification_sounds.h"
#include <assert.h>
#include <stdlib.h>

NSAlert *BloodDeviceWarning(BOOL menuBar);
BOOL BloodEraseDeviceData(NSString *home, BOOL menuBar, BloodCloudIdentity *identity,
                          BloodSoundLibrary *sounds, BOOL (^clearWeb)(void));
uint64_t codevisor_device_reset(uint64_t choice);

@interface TestIdentity : BloodCloudIdentity
@property BOOL available;
@property unsigned cleared;
@end

@implementation TestIdentity
- (BOOL)clear:(NSError **)error {
    assert(!error);
    ++_cleared;
    return _available;
}
@end

@interface TestSounds : BloodSoundLibrary
@property BOOL available;
@property unsigned cleared;
@end

@implementation TestSounds
- (NSArray<NSDictionary *> *)sounds {
    return @[@{@"index": @1000}];
}
- (BOOL)remove:(uint64_t)index {
    assert(index == 1000);
    ++_cleared;
    return _available;
}
@end

static void Cancellation(void) {
    NSAlert *alert = BloodDeviceWarning(NO);
    assert([alert.messageText isEqual:@"Delete Blood data on this Mac?"]);
    assert([alert.informativeText containsString:@"server chats"]);
    assert(![alert.informativeText containsString:@"Menu bar"]);
    assert(alert.buttons.count == 2);
    NSButton *cancel = alert.buttons[0];
    assert([cancel.title isEqual:@"Cancel"] && [cancel.keyEquivalent isEqual:@"\r"]);
    assert(!cancel.hasDestructiveAction);
    NSButton *erase = alert.buttons[1];
    assert(erase.keyEquivalent.length == 0 && erase.hasDestructiveAction);
    assert([erase.title isEqual:@"Delete and Restart"]);
    assert([BloodDeviceWarning(YES).informativeText containsString:@"Menu bar mode will stay on"]);
    for (uint64_t i = 0; i < 4; ++i) assert(!codevisor_device_reset(i));
}

static void Persistence(void) {
    char path[PATH_MAX];
    assert(realpath(NSTemporaryDirectory().fileSystemRepresentation, path));
    NSString *pattern = [@(path) stringByAppendingPathComponent:@"BloodScope.XXXXXX"];
    assert([pattern getFileSystemRepresentation:path maxLength:sizeof(path)]);
    assert(mkdtemp(path));
    NSString *base = @(path);
    TestIdentity *identity = [TestIdentity new];
    TestSounds *library = [[TestSounds alloc] initWithFolder:[NSURL fileURLWithPath:base] identifier:@"test"];
    __block int cleared = 0;
    BOOL (^web)(void) = ^{
        cleared++;
        return (BOOL)(cleared > 1);
    };
    assert(!BloodEraseDeviceData(@"invalid", NO, identity, library, web));
    assert(!identity.cleared && !cleared && !library.cleared);
    assert(!BloodEraseDeviceData(base, NO, identity, library, web));
    assert(identity.cleared == 1 && !cleared && !library.cleared);
    identity.available = YES;
    assert(!BloodEraseDeviceData(base, NO, identity, library, web));
    assert(identity.cleared == 2 && cleared == 1 && !library.cleared);
    assert(!BloodEraseDeviceData(base, NO, identity, library, web));
    assert(identity.cleared == 3 && cleared == 2 && library.cleared == 1);
    library.available = YES;
    assert(BloodEraseDeviceData(base, NO, identity, library, web));
    assert(identity.cleared == 4 && cleared == 3 && library.cleared == 2);
    assert([NSFileManager.defaultManager removeItemAtPath:base error:NULL]);
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        Cancellation();
        Persistence();
    }
    return 0;
}
