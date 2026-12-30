#import <Foundation/Foundation.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/stat.h>
#include <unistd.h>

BOOL BloodRecycleWith(NSData *request, BOOL (^recycle)(NSURL *));

static void Require(BOOL passed, const char *message) {
    if (passed) return;
    fprintf(stderr, "RecycleTests: %s\n", message);
    exit(EXIT_FAILURE);
}

static NSString *FixtureRoot(const char *base) {
    char resolved[PATH_MAX];
    Require(base && realpath(base, resolved), "Expected an existing fixture directory");
    NSString *name = [@"BloodRecycle-" stringByAppendingString:NSUUID.UUID.UUIDString];
    NSString *root = [[NSString stringWithUTF8String:resolved] stringByAppendingPathComponent:name];
    Require(mkdir(root.UTF8String, 0700) == 0, "Could not create fixture root");
    fprintf(stderr, "RecycleTests fixtures: %s\n", root.UTF8String);
    return root;
}

static NSString *File(NSString *root, NSString *name) {
    NSString *path = [root stringByAppendingPathComponent:name];
    int fd = open(path.UTF8String, O_WRONLY | O_CREAT | O_EXCL, 0600);
    Require(fd >= 0 && close(fd) == 0, "Could not create fixture file");
    return path;
}

static NSDictionary *Item(NSString *path) {
    struct stat info;
    Require(lstat(path.UTF8String, &info) == 0, "Missing fixture");
    struct timespec birth = info.st_birthtimespec;
    long long nanos = birth.tv_sec * 1000000000LL + birth.tv_nsec;
    return @{
        @"path": path,
        @"dev": [NSString stringWithFormat:@"%d", (int)info.st_dev],
        @"ino": [NSString stringWithFormat:@"%llu", (unsigned long long)info.st_ino],
        @"birthtimeNs": [NSString stringWithFormat:@"%lld", nanos],
        @"folder": S_ISDIR(info.st_mode) ? @YES : @NO
    };
}

static NSDictionary *Changing(NSDictionary *item, NSString *key, id value) {
    NSMutableDictionary *copy = item.mutableCopy;
    copy[key] = value;
    return copy;
}

static NSData *JSON(id value) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:value options:0 error:NULL];
    Require(data != nil, "Could not encode fixture");
    return data;
}

static void Reject(NSData *request) {
    __block NSUInteger calls = 0;
    BOOL result = BloodRecycleWith(request, ^BOOL(NSURL *url) {
        calls++;
        return YES;
    });
    Require(!result && !calls, "Invalid batch reached the recycler or returned success");
}

static void TestRequest(NSDictionary *file) {
    Reject(nil);
    Reject(NSData.data);
    Reject([@"[" dataUsingEncoding:NSUTF8StringEncoding]);
    Reject(JSON(file));
    Reject(JSON(@[]));
    Reject(JSON(@[file, NSNull.null]));
    Reject(JSON(@[file, @[]]));
    Reject(JSON(@[Changing(file, @"extra", @YES)]));
    Reject(JSON(@[Changing(file, @"folder", nil)]));
    Reject(JSON(@[Changing(file, @"folder", @0)]));
    Reject(JSON(@[Changing(file, @"folder", @YES)]));
    Reject(JSON(@[Changing(file, @"path", NSNull.null)]));
    for (NSString *key in @[@"dev", @"ino", @"birthtimeNs"]) {
        Reject(JSON(@[Changing(file, key, @([file[key] longLongValue]))]));
        Reject(JSON(@[Changing(file, key, [@"0" stringByAppendingString:file[key]])]));
        Reject(JSON(@[Changing(file, key, @"18446744073709551616")]));
    }

    NSData *valid = JSON(@[file]);
    Require(!BloodRecycleWith(valid, nil), "Accepted a missing recycler");
    NSString *text = [[NSString alloc] initWithData:valid encoding:NSUTF8StringEncoding];
    Reject([text dataUsingEncoding:NSUTF16StringEncoding]);
    NSMutableData *invalid = valid.mutableCopy;
    [invalid appendBytes:"\xff" length:1];
    Reject(invalid);
}

static void TestPaths(NSString *root, NSDictionary *file, NSDictionary *folder) {
    NSString *path = file[@"path"];
    NSString *name = path.lastPathComponent;
    NSString *dot = [NSString stringWithFormat:@"%@/./%@", root, name];
    NSString *parent = [NSString stringWithFormat:@"%@/../%@", folder[@"path"], name];
    NSString *nul = [path stringByAppendingFormat:@"%Ctail", (unichar)0];
    for (NSString *bad in @[name, @"", dot, parent, nul, [root stringByAppendingPathComponent:@"missing"]]) {
        Reject(JSON(@[Changing(file, @"path", bad)]));
    }
    Reject(JSON(@[Changing(folder, @"path", @"/")]));
    Reject(JSON(@[Changing(folder, @"path", NSHomeDirectory())]));
    Reject(JSON(@[Changing(folder, @"path", [folder[@"path"] stringByAppendingString:@"/"])]));
    Reject(JSON(@[Changing(folder, @"folder", @NO)]));
    Reject(JSON(@[Changing(folder, @"folder", @1)]));
    Reject(JSON(@[file, file]));

    NSDictionary *child = Item(File(folder[@"path"], @"child"));
    Reject(JSON(@[child, folder]));
    Reject(JSON(@[folder, child]));
}

static void TestKinds(NSString *root, NSDictionary *file, NSDictionary *folder) {
    NSString *alias = [root stringByAppendingPathComponent:@"alias"];
    Require(symlink([file[@"path"] UTF8String], alias.UTF8String) == 0, "Could not link file");
    Reject(JSON(@[Item(alias)]));
    Reject(JSON(@[Changing(file, @"path", alias)]));

    NSString *linked = [root stringByAppendingPathComponent:@"linked"];
    Require(symlink([folder[@"path"] UTF8String], linked.UTF8String) == 0, "Could not link folder");
    Reject(JSON(@[Changing(folder, @"path", linked)]));
    NSString *nested = File(folder[@"path"], @"nested");
    Reject(JSON(@[Changing(Item(nested), @"path", [linked stringByAppendingPathComponent:@"nested"])]));

    NSString *pipe = [root stringByAppendingPathComponent:@"pipe"];
    Require(mkfifo(pipe.UTF8String, 0600) == 0, "Could not create FIFO");
    Reject(JSON(@[Item(pipe)]));

    NSString *source = File(root, @"source");
    NSString *other = [root stringByAppendingPathComponent:@"other"];
    Require(link(source.UTF8String, other.UTF8String) == 0, "Could not create hard link");
    Reject(JSON(@[Item(source)]));
}

static void TestBatch(NSDictionary *file, NSDictionary *folder) {
    NSArray *items = @[file, folder];
    NSMutableArray *paths = [NSMutableArray array];
    BOOL result = BloodRecycleWith(JSON(items), ^BOOL(NSURL *url) {
        Require(url.isFileURL, "Expected a file URL");
        [paths addObject:url.path];
        return YES;
    });
    Require(result && [paths isEqual:@[file[@"path"], folder[@"path"]]], "Wrong batch or callback order");

    for (NSString *key in @[@"dev", @"ino", @"birthtimeNs"]) {
        NSString *changed = [folder[key] isEqual:@"0"] ? @"1" : @"0";
        Reject(JSON(@[file, Changing(folder, key, changed)]));
    }
    __block NSUInteger calls = 0;
    result = BloodRecycleWith(JSON(items), ^BOOL(NSURL *url) {
        calls++;
        return NO;
    });
    Require(!result && calls == 1, "Continued after failure");
}

static void TestReplacement(NSString *root, NSDictionary *first) {
    NSString *pending = File(root, @"pending");
    NSString *saved = [root stringByAppendingPathComponent:@"saved"];
    NSData *request = JSON(@[first, Item(pending)]);
    __block NSUInteger calls = 0;
    BOOL result = BloodRecycleWith(request, ^BOOL(NSURL *url) {
        calls++;
        if (calls == 1) {
            Require(renamex_np(pending.UTF8String, saved.UTF8String, RENAME_EXCL) == 0, "Could not move fixture");
            File(root, @"pending");
        }
        return YES;
    });
    Require(!result && calls == 1, "Recycled a replaced file");
}

static void TestRedirectedParent(NSString *root, NSDictionary *first) {
    NSString *parent = [root stringByAppendingPathComponent:@"parent"];
    NSString *moved = [root stringByAppendingPathComponent:@"moved"];
    Require(mkdir(parent.UTF8String, 0700) == 0, "Could not create parent");
    NSData *request = JSON(@[first, Item(File(parent, @"child"))]);

    __block NSUInteger calls = 0;
    BOOL result = BloodRecycleWith(request, ^BOOL(NSURL *url) {
        calls++;
        if (calls == 1) {
            Require(renamex_np(parent.UTF8String, moved.UTF8String, RENAME_EXCL) == 0, "Could not move parent");
            Require(symlink(moved.UTF8String, parent.UTF8String) == 0, "Could not redirect parent");
        }
        return YES;
    });
    Require(!result && calls == 1, "Followed a new symlink to the original inode");
}

static void TestLimit(NSString *root) {
    NSMutableArray *items = [NSMutableArray array];
    for (NSUInteger index = 0; index < 256; index++) {
        [items addObject:Item(File(root, @(index).stringValue))];
    }
    __block NSUInteger calls = 0;
    BOOL result = BloodRecycleWith(JSON(items), ^BOOL(NSURL *url) {
        calls++;
        return YES;
    });
    Require(result && calls == 256, "Rejected the maximum batch");
    [items addObject:Item(File(root, @"overflow"))];
    Reject(JSON(items));
}

int main(int argc, char **argv) {
    @autoreleasepool {
        Require(argc <= 2, "Expected at most one fixture directory");
        const char *base = argc == 2 ? argv[1] : NSTemporaryDirectory().fileSystemRepresentation;
        NSString *root = FixtureRoot(base);
        NSDictionary *file = Item(File(root, @"snow 雪 #1%"));
        NSString *path = [root stringByAppendingPathComponent:@"folder"];
        Require(mkdir(path.UTF8String, 0700) == 0, "Could not create fixture folder");
        NSDictionary *folder = Item(path);

        TestRequest(file);
        TestPaths(root, file, folder);
        TestKinds(root, file, folder);
        TestBatch(file, folder);
        TestReplacement(root, file);
        TestRedirectedParent(root, file);
        TestLimit(root);
    }
    return 0;
}
