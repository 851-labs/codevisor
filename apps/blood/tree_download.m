#import <Foundation/Foundation.h>
#include <dirent.h>
#include <dispatch/dispatch.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/acl.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <unistd.h>

enum {
    MaxRequest = 900000,
    MaxPaths = 1024,
    MaxCopies = 10000,
    MaxDepth = 64,
    MaxEntries = 65536,
    BufferSize = 65536,
    ReadFlags = O_RDONLY | O_NONBLOCK | O_NOCTTY | O_CLOEXEC | O_NOFOLLOW_ANY,
    FolderFlags = ReadFlags | O_DIRECTORY
};

enum { TreePending, TreeDone, TreeError, TreePartial };

typedef struct {
    struct stat downloads;
    NSUInteger remaining;
} TreeBudget;

@interface BloodDownloadEntry : NSObject {
@public
    NSString *name;
    struct stat source;
    struct stat staged;
    NSMutableArray<BloodDownloadEntry *> *children;
    BOOL created;
}
@end

@implementation BloodDownloadEntry
@end

static uint64_t currentTicket;
static _Atomic uint64_t result = TreeError;
static dispatch_queue_t downloadQueue;

static NSArray<NSString *> *readPaths(const uint8_t *json, uint64_t length);
static uint64_t exportPaths(NSArray<NSString *> *paths, NSURL *folder);

static uint64_t beginDownload(const uint8_t *json, uint64_t length, NSURL *(^destination)(void)) {
    @autoreleasepool {
        if (!NSThread.isMainThread || result == TreePending) return 0;
        NSArray *paths = readPaths(json, length);
        if (!paths) return 0;

        if (!downloadQueue) downloadQueue = dispatch_queue_create("com.codevisor.tree-download", DISPATCH_QUEUE_SERIAL);
        if (++currentTicket == 0) ++currentTicket;
        result = TreePending;
        dispatch_async(downloadQueue, ^{
            @autoreleasepool {
                result = exportPaths(paths, destination());
            }
        });
        return currentTicket;
    }
}

uint64_t codevisor_tree_download(const uint8_t *json, uint64_t length) {
    return beginDownload(json, length, ^NSURL *{
        return [NSFileManager.defaultManager URLsForDirectory:NSDownloadsDirectory inDomains:NSUserDomainMask].firstObject;
    });
}

uint64_t codevisor_tree_result(uint64_t ticket) {
    if (!NSThread.isMainThread || !ticket || ticket != currentTicket) return TreeError;
    return result;
}

static BOOL safeName(NSString *name) {
    if (!name.length || [name lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > NAME_MAX) return NO;
    static NSRegularExpression *unsafe, *invisible;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        NSString *pattern = @"\\A[\\p{White_Space}\\p{Default_Ignorable_Code_Point}]|[\\p{White_Space}\\uFEFF]\\z"
                             @"|[/\\\\:\\p{Cc}\\p{Bidi_Control}\\p{Zl}\\p{Zp}]";
        unsafe = [NSRegularExpression regularExpressionWithPattern:pattern options:0 error:NULL];
        invisible = [NSRegularExpression regularExpressionWithPattern:@"\\p{Default_Ignorable_Code_Point}"
                                                              options:0 error:NULL];
    });
    NSRange range = NSMakeRange(0, name.length);
    if (!unsafe || !invisible || [unsafe firstMatchInString:name options:0 range:range]) return NO;
    NSString *plain = [invisible stringByReplacingMatchesInString:name options:0 range:range withTemplate:@""];
    plain = [plain stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].lowercaseString;
    return ![plain isEqual:@"."] && ![plain isEqual:@".."] && ![plain isEqual:@".git"] && ![plain isEqual:@"..namedfork"];
}

static BOOL safePath(NSString *path) {
    if (![path isKindOfClass:NSString.class] || ![path hasPrefix:@"/"]) return NO;
    NSUInteger bytes = [path lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
    if (!path.UTF8String || bytes >= PATH_MAX || strlen(path.UTF8String) != bytes) return NO;
    for (NSString *part in [[path substringFromIndex:1] componentsSeparatedByString:@"/"]) {
        if (!safeName(part)) return NO;
    }
    return YES;
}

static NSArray<NSString *> *readPaths(const uint8_t *json, uint64_t length) {
    if (!json || !length || length > MaxRequest || memchr(json, 0, length)) return nil;
    NSData *data = [NSData dataWithBytes:json length:length];
    NSString *text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    if (!text) return nil;
    if ([text rangeOfString:@",\\s*\\]\\s*\\z" options:NSRegularExpressionSearch].location != NSNotFound) return nil;

    NSArray *paths = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    if (![paths isKindOfClass:NSArray.class] || !paths.count || paths.count > MaxPaths) return nil;
    NSMutableSet *seen = [NSMutableSet set];
    for (NSString *path in paths) {
        @autoreleasepool {
            if (!safePath(path)) return nil;
            NSString *key = path.precomposedStringWithCanonicalMapping;
            if ([seen containsObject:key]) return nil;
            [seen addObject:key];
        }
    }

    NSMutableArray *roots = [NSMutableArray array];
    for (NSString *path in paths) {
        @autoreleasepool {
            NSString *parent = path.precomposedStringWithCanonicalMapping.stringByDeletingLastPathComponent;
            while (parent.length > 1 && ![seen containsObject:parent]) parent = parent.stringByDeletingLastPathComponent;
            if (parent.length == 1) [roots addObject:path];
        }
    }
    return roots.count ? roots : nil;
}

static BOOL sameEntry(const struct stat *a, const struct stat *b) {
    return a->st_dev == b->st_dev && a->st_ino == b->st_ino &&
           a->st_birthtimespec.tv_sec == b->st_birthtimespec.tv_sec &&
           a->st_birthtimespec.tv_nsec == b->st_birthtimespec.tv_nsec;
}

static BOOL unchanged(const struct stat *a, const struct stat *b) {
    return sameEntry(a, b) && a->st_mode == b->st_mode && a->st_size == b->st_size &&
           a->st_nlink == b->st_nlink && a->st_uid == b->st_uid &&
           a->st_mtimespec.tv_sec == b->st_mtimespec.tv_sec && a->st_mtimespec.tv_nsec == b->st_mtimespec.tv_nsec &&
           a->st_ctimespec.tv_sec == b->st_ctimespec.tv_sec && a->st_ctimespec.tv_nsec == b->st_ctimespec.tv_nsec;
}

static BOOL matches(int fd, const struct stat *expected) {
    struct stat current;
    return fstat(fd, &current) == 0 && unchanged(expected, &current);
}

static BOOL localVolume(int fd) {
    struct statfs volume;
    return fstatfs(fd, &volume) == 0 && (volume.f_flags & MNT_LOCAL);
}

static int openDownloads(NSURL *folder, struct stat *identity) {
    if (!folder.isFileURL || folder.host.length || !safePath(folder.path)) return -1;
    int fd = open(folder.path.UTF8String, FolderFlags);
    if (fd < 0) return -1;
    if (localVolume(fd) && !fstat(fd, identity) && identity->st_uid == geteuid() &&
        !(identity->st_mode & (S_IWGRP | S_IWOTH))) return fd;
    close(fd);
    return -1;
}

static BOOL stillDownloads(NSURL *folder, const struct stat *identity) {
    struct stat current;
    int fd = openDownloads(folder, &current);
    if (fd < 0) return NO;
    close(fd);
    return sameEntry(identity, &current);
}

static NSString *actualPath(int fd) {
    char path[PATH_MAX];
    if (fcntl(fd, F_GETPATH, path) != 0) return nil;
    return [NSString stringWithUTF8String:path].precomposedStringWithCanonicalMapping;
}

static BOOL snapshot(int parent, const char *name, struct stat *info) {
    if (fstatat(parent, name, info, AT_SYMLINK_NOFOLLOW) != 0) return NO;
    return S_ISDIR(info->st_mode) || (S_ISREG(info->st_mode) && info->st_nlink == 1 && info->st_size >= 0);
}

static int openChecked(int parent, const char *name, const struct stat *expected) {
    if (parent == AT_FDCWD) {
        NSString *path = [NSString stringWithUTF8String:name];
        int directory = open(path.stringByDeletingLastPathComponent.UTF8String, FolderFlags);
        if (directory < 0) return -1;
        int fd = openChecked(directory, path.lastPathComponent.UTF8String, expected);
        close(directory);
        return fd;
    }
    struct stat current;
    if (!snapshot(parent, name, &current) || !unchanged(expected, &current)) return -1;
    int flags = S_ISDIR(expected->st_mode) ? FolderFlags : ReadFlags;
    int fd = openat(parent, name, flags);
    if (fd < 0 || matches(fd, expected)) return fd;
    close(fd);
    return -1;
}

static BOOL scanTree(int parent, const char *name, BloodDownloadEntry *entry, TreeBudget *budget, NSUInteger depth);

static BloodDownloadEntry *selectedEntry(NSString *path, NSString *downloads, TreeBudget *budget) {
    int parent = open(path.stringByDeletingLastPathComponent.UTF8String, FolderFlags);
    if (parent < 0) return nil;
    BloodDownloadEntry *entry = [BloodDownloadEntry new];
    entry->name = path.lastPathComponent;
    BOOL valid = snapshot(parent, entry->name.UTF8String, &entry->source);
    close(parent);
    if (!valid) return nil;

    int fd = openChecked(AT_FDCWD, path.UTF8String, &entry->source);
    if (fd < 0) return nil;
    NSString *actual = actualPath(fd);
    valid = localVolume(fd) && [actual isEqual:path.precomposedStringWithCanonicalMapping];
    close(fd);
    if (!valid || [downloads isEqual:actual] || [downloads hasPrefix:[actual stringByAppendingString:@"/"]]) return nil;
    if (!scanTree(AT_FDCWD, path.UTF8String, entry, budget, 0)) return nil;
    return entry;
}

static BOOL makePrivate(int fd, mode_t mode) {
    acl_t empty = acl_init(0);
    if (!empty) return NO;
    int status = acl_set_fd(fd, empty);
    acl_free(empty);
    return !status && !fchmod(fd, mode);
}

static int createStage(int parent, const char *name, BloodDownloadEntry *entry) {
    BOOL folder = S_ISDIR(entry->source.st_mode);
    int fd;
    if (folder) {
        if (mkdirat(parent, name, 0700) != 0) return -1;
        if (fstatat(parent, name, &entry->staged, AT_SYMLINK_NOFOLLOW) || !S_ISDIR(entry->staged.st_mode)) return -1;
        entry->created = YES;
        fd = openat(parent, name, FolderFlags);
    } else {
        fd = openat(parent, name, O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW | O_CLOEXEC, 0600);
    }
    if (fd < 0) return -1;
    struct stat info;
    if (!fstat(fd, &info) && (!folder || sameEntry(&entry->staged, &info))) {
        entry->created = YES;
        entry->staged = info;
        if (info.st_uid == geteuid() && makePrivate(fd, folder ? 0700 : 0600)) return fd;
    }
    close(fd);
    return -1;
}

static BOOL writeBytes(int fd, const uint8_t *bytes, size_t length) {
    while (length) {
        ssize_t count = write(fd, bytes, length);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) return NO;
        bytes += count;
        length -= count;
    }
    return YES;
}

static BOOL copyBytes(int input, int output, off_t remaining) {
    uint8_t *buffer = malloc(BufferSize);
    if (!buffer) return NO;
    while (remaining > 0) {
        ssize_t count = read(input, buffer, MIN(remaining, BufferSize));
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0 || !writeBytes(output, buffer, count)) break;
        remaining -= count;
    }
    free(buffer);
    return remaining == 0;
}

static BOOL visitNames(int fd, BOOL (^visit)(NSString *)) {
    int fresh = openat(fd, ".", FolderFlags);
    if (fresh < 0) return NO;
    DIR *stream = fdopendir(fresh);
    if (!stream) {
        close(fresh);
        return NO;
    }
    BOOL ok = YES;
    while (ok) {
        @autoreleasepool {
            errno = 0;
            struct dirent *item = readdir(stream);
            if (!item) {
                ok = errno == 0;
                break;
            }
            if (!strcmp(item->d_name, ".") || !strcmp(item->d_name, "..")) continue;
            NSString *name = [NSString stringWithUTF8String:item->d_name];
            ok = safeName(name) && !strcmp(name.UTF8String, item->d_name) && visit(name);
        }
    }
    return closedir(stream) == 0 && ok;
}

static BOOL scanTree(int parent, const char *name, BloodDownloadEntry *entry, TreeBudget *budget, NSUInteger depth) {
    if (depth > MaxDepth || !budget->remaining || sameEntry(&budget->downloads, &entry->source)) return NO;
    budget->remaining--;
    if (S_ISREG(entry->source.st_mode)) return YES;
    int input = openat(parent, name, FolderFlags);
    if (input < 0) return NO;
    entry->children = [NSMutableArray array];
    BOOL ok = matches(input, &entry->source) && visitNames(input, ^BOOL(NSString *childName) {
        BloodDownloadEntry *child = [BloodDownloadEntry new];
        child->name = childName;
        if (!snapshot(input, childName.UTF8String, &child->source)) return NO;
        if (child->source.st_dev != entry->source.st_dev) return NO;
        [entry->children addObject:child];
        return scanTree(input, childName.UTF8String, child, budget, depth + 1);
    });
    if (ok) ok = matches(input, &entry->source);
    close(input);
    return ok;
}

static BOOL stageEntry(int parent, const char *name, int directory, const char *partial, BloodDownloadEntry *entry) {
    int input = openChecked(parent, name, &entry->source);
    if (input < 0) return NO;
    int output = createStage(directory, partial, entry);
    BOOL ok = output >= 0;
    if (ok && S_ISDIR(entry->source.st_mode)) {
        for (BloodDownloadEntry *child in entry->children) {
            if (!stageEntry(input, child->name.UTF8String, output, child->name.UTF8String, child)) {
                ok = NO;
                break;
            }
        }
    } else if (ok) {
        ok = copyBytes(input, output, entry->source.st_size);
    }
    if (ok) ok = matches(input, &entry->source) && !fstat(output, &entry->staged);
    if (output >= 0 && close(output)) ok = NO;
    close(input);
    return ok;
}

static void discardStage(int parent, const char *name, BloodDownloadEntry *entry) {
    struct stat current;
    if (!entry->created || fstatat(parent, name, &current, AT_SYMLINK_NOFOLLOW)) return;
    if (!sameEntry(&entry->staged, &current)) return;
    BOOL folder = S_ISDIR(current.st_mode);
    if (folder && entry->children.count) {
        int fd = openat(parent, name, FolderFlags);
        if (fd < 0) return;
        if (!fstat(fd, &current) && sameEntry(&entry->staged, &current)) {
            for (BloodDownloadEntry *child in entry->children) discardStage(fd, child->name.UTF8String, child);
        }
        close(fd);
    }
    if (!fstatat(parent, name, &current, AT_SYMLINK_NOFOLLOW) && sameEntry(&entry->staged, &current)) {
        unlinkat(parent, name, folder ? AT_REMOVEDIR : 0);
    }
}

static BOOL verifyEntry(int parent, const char *name, BloodDownloadEntry *entry, BOOL staged) {
    const struct stat *expected = staged ? &entry->staged : &entry->source;
    int fd = openChecked(parent, name, expected);
    if (fd < 0) return NO;
    BOOL ok = YES;
    if (staged) {
        mode_t mode = S_ISDIR(entry->source.st_mode) ? 0700 : 0600;
        ok = expected->st_uid == geteuid() && (expected->st_mode & 07777) == mode;
        if (ok && mode == 0600) ok = expected->st_nlink == 1 && expected->st_size == entry->source.st_size;
        if (ok && mode == 0700) {
            __block NSUInteger count = 0;
            ok = visitNames(fd, ^BOOL(NSString *child) { return ++count <= entry->children.count; });
            ok = ok && count == entry->children.count;
        }
    }
    if (ok) {
        for (BloodDownloadEntry *child in entry->children) {
            if (!verifyEntry(fd, child->name.UTF8String, child, staged)) {
                ok = NO;
                break;
            }
        }
    }
    if (ok) ok = matches(fd, expected);
    close(fd);
    return ok;
}

static NSString *copyName(NSString *name, NSUInteger copy, BOOL folder) {
    if (copy == 1) return name;
    if (folder || !name.pathExtension.length) return [NSString stringWithFormat:@"%@ %lu", name, (unsigned long)copy];
    return [NSString stringWithFormat:@"%@ %lu.%@", name.stringByDeletingPathExtension, (unsigned long)copy, name.pathExtension];
}

static BOOL publish(int directory, NSURL *folder, const struct stat *identity, NSString *path,
                    const char *partial, BloodDownloadEntry *entry) {
    for (NSUInteger copy = 1; copy <= MaxCopies; copy++) {
        @autoreleasepool {
            NSString *candidate = copyName(entry->name, copy, S_ISDIR(entry->source.st_mode));
            struct stat current;
            if (!fstatat(directory, candidate.UTF8String, &current, AT_SYMLINK_NOFOLLOW)) continue;
            if (errno != ENOENT || !verifyEntry(AT_FDCWD, path.UTF8String, entry, NO)) return NO;
            if (!verifyEntry(directory, partial, entry, YES)) return NO;
            if (!stillDownloads(folder, identity)) return NO;
            int source = openChecked(AT_FDCWD, path.UTF8String, &entry->source);
            if (source < 0) return NO;
            close(source);
            if (fstatat(directory, partial, &current, AT_SYMLINK_NOFOLLOW) || !unchanged(&entry->staged, &current)) return NO;
            if (!renameatx_np(directory, partial, directory, candidate.UTF8String, RENAME_EXCL)) return YES;
            if (errno != EEXIST) return NO;
        }
    }
    return NO;
}

static uint64_t exportBatch(NSArray<NSString *> *paths, NSURL *folder, int directory, TreeBudget *budget) {
    NSString *downloads = actualPath(directory);
    if (!downloads) return TreeError;
    NSMutableArray *entries = [NSMutableArray array];
    for (NSString *path in paths) {
        id entry = selectedEntry(path, downloads, budget);
        [entries addObject:entry ?: NSNull.null];
    }

    NSUInteger saved = 0;
    for (NSUInteger i = 0; i < paths.count; i++) {
        @autoreleasepool {
            if (entries[i] == NSNull.null) continue;
            BloodDownloadEntry *entry = entries[i];
            NSString *path = paths[i];
            NSString *stage = [NSString stringWithFormat:@".codevisor-blood-%@.partial", NSUUID.UUID.UUIDString];
            const char *partial = stage.UTF8String;
            if (stageEntry(AT_FDCWD, path.UTF8String, directory, partial, entry) &&
                publish(directory, folder, &budget->downloads, path, partial, entry)) {
                saved++;
            } else {
                discardStage(directory, partial, entry);
            }
            [entries replaceObjectAtIndex:i withObject:NSNull.null];
        }
    }
    if (saved == paths.count) return TreeDone;
    return saved ? TreePartial : TreeError;
}

static uint64_t exportPaths(NSArray<NSString *> *paths, NSURL *folder) {
    TreeBudget budget = {.remaining = MaxEntries};
    int directory = openDownloads(folder, &budget.downloads);
    if (directory < 0) return TreeError;
    uint64_t status = exportBatch(paths, folder, directory, &budget);
    close(directory);
    return status;
}
