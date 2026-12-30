#import <CoreFoundation/CoreFoundation.h>
#import <Foundation/Foundation.h>
#include <limits.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

static const NSUInteger maximumItems = 256;
static const int64_t nanosecondsPerSecond = 1000000000;

static NSArray *readItems(NSData *request) {
    if (![request isKindOfClass:NSData.class] || !request.length) return nil;
    if (memchr(request.bytes, 0, request.length)) return nil;
    if (![[NSString alloc] initWithData:request encoding:NSUTF8StringEncoding]) return nil;

    NSArray *items = [NSJSONSerialization JSONObjectWithData:request options:0 error:NULL];
    if (![items isKindOfClass:NSArray.class]) return nil;
    if (!items.count || items.count > maximumItems) return nil;
    return items;
}

static BOOL matchesIdentity(NSDictionary *item, struct stat info) {
    if (![@(info.st_dev).stringValue isEqual:item[@"dev"]]) return NO;
    if (![@(info.st_ino).stringValue isEqual:item[@"ino"]]) return NO;

    struct timespec birth = info.st_birthtimespec;
    int64_t nanos;
    if (__builtin_mul_overflow(birth.tv_sec, nanosecondsPerSecond, &nanos)) return NO;
    if (__builtin_add_overflow(nanos, birth.tv_nsec, &nanos)) return NO;
    return [@(nanos).stringValue isEqual:item[@"birthtimeNs"]];
}

static BOOL allowedFolder(struct stat info) {
    if (!S_ISDIR(info.st_mode)) return NO;

    struct stat home;
    const char *path = NSHomeDirectory().fileSystemRepresentation;
    if (!path || stat(path, &home) != 0) return NO;
    return info.st_dev != home.st_dev || info.st_ino != home.st_ino;
}

static BOOL canonicalPath(NSString *path) {
    const char *input = path.UTF8String;
    if (!input || strlen(input) != [path lengthOfBytesUsingEncoding:NSUTF8StringEncoding]) return NO;

    char resolved[PATH_MAX];
    return realpath(input, resolved) && !strcmp(input, resolved);
}

static BOOL matchesURL(NSURL *url, NSString *path, struct stat info) {
    const char *target = url.fileSystemRepresentation;
    if (!target) return NO;
    if (!strcmp(path.UTF8String, target)) return YES;

    char resolved[PATH_MAX];
    if (!realpath(target, resolved) || strcmp(path.UTF8String, resolved)) return NO;
    struct stat actual;
    if (lstat(target, &actual) != 0) return NO;
    return actual.st_dev == info.st_dev && actual.st_ino == info.st_ino;
}

static NSURL *checkedURL(NSDictionary *item) {
    if (![item isKindOfClass:NSDictionary.class] || item.count != 5) return nil;
    NSString *path = item[@"path"];
    if (![path isKindOfClass:NSString.class] || ![path hasPrefix:@"/"]) return nil;
    if (path.length == 1 || [path isEqual:NSHomeDirectory()]) return nil;

    NSNumber *folder = item[@"folder"];
    if (![folder isKindOfClass:NSNumber.class]) return nil;
    if (CFGetTypeID((__bridge CFTypeRef)folder) != CFBooleanGetTypeID()) return nil;
    if (!canonicalPath(path)) return nil;
    NSURL *url = [NSURL fileURLWithPath:path isDirectory:folder.boolValue];

    struct stat info;
    if (lstat(path.UTF8String, &info) != 0 || !matchesIdentity(item, info)) return nil;
    if (folder.boolValue) {
        if (!allowedFolder(info)) return nil;
    } else if (!S_ISREG(info.st_mode) || info.st_nlink != 1) {
        return nil;
    }
    if (!matchesURL(url, path, info)) return nil;
    return url;
}

static BOOL preflight(NSArray *items) {
    NSMutableSet<NSString *> *paths = [NSMutableSet set];
    for (NSDictionary *item in items) {
        if (!checkedURL(item)) return NO;
        NSString *path = [item[@"path"] precomposedStringWithCanonicalMapping].lowercaseString;
        if ([paths containsObject:path]) return NO;
        [paths addObject:path];
    }

    for (NSString *path in paths) {
        NSString *parent = path.stringByDeletingLastPathComponent;
        while (parent.length > 1) {
            if ([paths containsObject:parent]) return NO;
            parent = parent.stringByDeletingLastPathComponent;
        }
    }
    return YES;
}

BOOL BloodRecycleWith(NSData *request, BOOL (^recycle)(NSURL *)) {
    @autoreleasepool {
        @try {
            NSArray *items = readItems(request);
            if (!items || !recycle || !preflight(items)) return NO;

            for (NSDictionary *item in items) {
                NSURL *url = checkedURL(item);
                if (!url || !recycle(url)) return NO;
            }
            return YES;
        } @catch (NSException *exception) {
            return NO;
        }
    }
}

BOOL BloodRecycle(NSData *request) {
    return BloodRecycleWith(request, ^BOOL(NSURL *url) {
        return [NSFileManager.defaultManager trashItemAtURL:url resultingItemURL:NULL error:NULL];
    });
}
