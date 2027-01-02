#import <Foundation/Foundation.h>

uint64_t blood_trash_put(const uint8_t *path, uint64_t length) {
    @autoreleasepool {
        NSString *name = [[NSString alloc] initWithBytes:path length:length encoding:NSUTF8StringEncoding];
        if (!name.length) return 0;
        return [NSFileManager.defaultManager trashItemAtURL:[NSURL fileURLWithPath:name] resultingItemURL:nil error:nil];
    }
}
