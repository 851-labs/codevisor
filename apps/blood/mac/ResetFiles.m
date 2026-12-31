#import <Foundation/Foundation.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

static NSArray<NSString *> *ProfileNames(void) {
    return @[
        @"composer-drafts", @"plugin-consent", @"sidebar-selection", @"sidebar-sync", @"lan-preference",
        @"project-defaults", @"model-defaults", @"general-preferences", @"model-picker", @"project-stars",
        @"workspace-pins", @"workspace-sections", @"feed-position", @"machine-keys"
    ];
}

static BOOL IsProfile(NSString *name) {
    for (NSString *key in ProfileNames()) {
        NSString *base = [key stringByAppendingString:@".json"];
        if ([name isEqualToString:base]) return YES;
        if (![name hasPrefix:[base stringByAppendingString:@"."]]) continue;
        NSString *suffix = [name substringFromIndex:base.length + 1];
        if ([suffix isEqualToString:@"lock"])
            return [key isEqualToString:@"lan-preference"] || [key isEqualToString:@"sidebar-sync"];
        return suffix.length == 36 && [[NSUUID alloc] initWithUUIDString:suffix] != nil;
    }
    return NO;
}

static BOOL IsAttachment(NSString *name) {
    if (name.length != 69 || ![name hasSuffix:@".blob"]) return NO;
    NSCharacterSet *hex = [NSCharacterSet characterSetWithCharactersInString:@"abcdef0123456789"];
    NSString *stem = [name substringToIndex:64];
    return [stem rangeOfCharacterFromSet:hex.invertedSet].location == NSNotFound;
}

static BOOL Directory(int fd, BOOL private) {
    struct stat info;
    if (fd < 0 || fstat(fd, &info) || !S_ISDIR(info.st_mode) || info.st_uid != geteuid()) return NO;
    return private ? (info.st_mode & 07777) == 0700 : !(info.st_mode & 07022);
}

static BOOL Regular(const struct stat *info) {
    return S_ISREG(info->st_mode) && info->st_uid == geteuid() &&
        (info->st_mode & 07777) == 0600 && info->st_nlink == 1;
}

static BOOL Same(const struct stat *a, const struct stat *b) {
    return a->st_dev == b->st_dev && a->st_ino == b->st_ino &&
        a->st_size == b->st_size && a->st_ctimespec.tv_sec == b->st_ctimespec.tv_sec &&
        a->st_ctimespec.tv_nsec == b->st_ctimespec.tv_nsec;
}

@interface BloodResetEntry : NSObject {
    int _directory;
    int _lock;
    NSString *_name;
    struct stat _info;
}
- (instancetype)initWithDirectory:(int)directory name:(NSString *)name;
- (BOOL)erase;
@end

@implementation BloodResetEntry

- (instancetype)initWithDirectory:(int)directory name:(NSString *)name {
    self = [super init];
    if (!self) return nil;
    _lock = -1;
    _name = [name copy];
    _directory = directory;
    const char *file = name.fileSystemRepresentation;
    if (fstatat(directory, file, &_info, AT_SYMLINK_NOFOLLOW) || !Regular(&_info)) return nil;
    if ([name hasSuffix:@".lock"]) {
        _lock = openat(directory, file, O_RDONLY | O_NONBLOCK | O_EXLOCK | O_CLOEXEC | O_NOFOLLOW);
        struct stat held;
        if (_lock < 0 || fstat(_lock, &held) || held.st_size != 0 || !Same(&held, &_info)) return nil;
    }
    return self;
}

- (void)dealloc {
    if (_lock >= 0) close(_lock);
}

- (BOOL)erase {
    const char *file = _name.fileSystemRepresentation;
    struct stat current;
    if (!Directory(_directory, YES) || fstatat(_directory, file, &current, AT_SYMLINK_NOFOLLOW) ||
        !Regular(&current) || !Same(&current, &_info)) return NO;
    return unlinkat(_directory, file, 0) == 0;
}
@end

static BOOL Collect(NSMutableArray<BloodResetEntry *> *entries, int dir, BOOL attachment) {
    int copy = dup(dir);
    if (copy < 0) return NO;
    DIR *listing = fdopendir(copy);
    if (!listing) {
        close(copy);
        return NO;
    }
    BOOL ready = NO;
    for (;;) {
        errno = 0;
        struct dirent *entry = readdir(listing);
        if (!entry) {
            ready = errno == 0;
            break;
        }
        NSString *file = [NSString stringWithUTF8String:entry->d_name];
        if (!file || !(attachment ? IsAttachment(file) : IsProfile(file))) continue;
        BloodResetEntry *item = [[BloodResetEntry alloc] initWithDirectory:dir name:file];
        if (!item) break;
        [entries addObject:item];
    }
    closedir(listing);
    return ready;
}

static BOOL KeepMenuBar(int folder) {
    const char *name = "general-preferences.json";
    const char json[] = "{\"menu_bar\":true,\"ask_quit\":true,\"ask_working\":true,\"appearance\":\"system\"}\n";
    int fd = openat(folder, name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    if (fd < 0) return NO;
    ssize_t written;
    do {
        written = write(fd, json, sizeof(json) - 1);
    } while (written < 0 && errno == EINTR);
    BOOL saved = written == (ssize_t)sizeof(json) - 1 && !fsync(fd);
    struct stat info;
    struct stat current;
    BOOL same = !fstat(fd, &info) && Regular(&info) &&
        !fstatat(folder, name, &current, AT_SYMLINK_NOFOLLOW) && Same(&info, &current);
    if (!saved && same) unlinkat(folder, name, 0);
    return !close(fd) && same && saved;
}

static const int FolderFlags = O_DIRECTORY | O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK;

static BOOL ProcessFiles(int root, BOOL menuBar, BOOL erase) {
    int blobs = openat(root, "Draft Attachments", FolderFlags);
    if (blobs < 0 && errno != ENOENT) return NO;
    NSMutableArray<BloodResetEntry *> *entries = [NSMutableArray array];
    BOOL ready = Collect(entries, root, NO);
    if (blobs >= 0) ready = ready && Directory(blobs, YES) && Collect(entries, blobs, YES);
    if (ready && erase) {
        for (BloodResetEntry *entry in entries) {
            if (![entry erase]) {
                ready = NO;
                break;
            }
        }
        if (ready && menuBar) ready = KeepMenuBar(root);
    }
    if (blobs >= 0) close(blobs);
    return ready;
}

BOOL BloodResetFiles(NSString *home, BOOL menuBar, BOOL erase) {
    @autoreleasepool {
        if (![home hasPrefix:@"/"] || home.length < 2) return NO;
        char canonical[PATH_MAX];
        if (!realpath(home.fileSystemRepresentation, canonical) ||
            ![home isEqualToString:@(canonical)]) return NO;
        int dir = open(canonical, O_DIRECTORY | O_RDONLY | O_CLOEXEC | O_NOFOLLOW_ANY);
        if (dir < 0) return NO;
        BOOL valid = Directory(dir, NO);
        for (NSString *name in @[@"Library", @"Application Support", @"Codevisor Blood"]) {
            if (!valid) break;
            int next = openat(dir, name.fileSystemRepresentation, FolderFlags);
            int issue = errno;
            close(dir);
            if (next < 0) return issue == ENOENT;
            dir = next;
            valid = Directory(dir, [name isEqualToString:@"Codevisor Blood"]);
        }
        BOOL success = valid && ProcessFiles(dir, menuBar, erase);
        close(dir);
        return success;
    }
}
