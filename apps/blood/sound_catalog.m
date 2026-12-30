#import "sound_catalog.h"
#import <CommonCrypto/CommonDigest.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <sys/stat.h>
#include <unistd.h>

enum {
    ChoiceLimit = 192,
    LabelLimit = 128,
    FileLimit = 32 * 1024 * 1024,
    ReadFlags = O_RDONLY | O_CLOEXEC | O_NOFOLLOW_ANY | O_NONBLOCK | O_NOCTTY,
    FolderFlags = ReadFlags | O_DIRECTORY
};
static const uint64_t FirstInstalled = 1000000000000000ULL;
static NSString *const SystemDomain = @"system";
static NSString *const LocalDomain = @"local";
static NSString *const UserDomain = @"user";

@interface BloodInstalledSound : NSObject
@property(nonatomic, copy) NSString *label;
@property(nonatomic, copy) NSURL *url;
@property(nonatomic) uint64_t index;
@property(nonatomic) BOOL inUserFolder;
@end

@implementation BloodInstalledSound
@end

static BloodSoundCatalog *catalog(void) {
    NSURL *library = [NSFileManager.defaultManager URLsForDirectory:NSLibraryDirectory inDomains:NSUserDomainMask].firstObject;
    NSURL *user = [library URLByAppendingPathComponent:@"Sounds" isDirectory:YES];
    NSURL *system = [NSURL fileURLWithPath:@"/System/Library/Sounds" isDirectory:YES];
    NSURL *local = [NSURL fileURLWithPath:@"/Library/Sounds" isDirectory:YES];
    return [[BloodSoundCatalog alloc] initWithSystem:system local:local user:user];
}

NSArray<NSDictionary *> *BloodInstalledSounds(void) {
    return catalog().sounds;
}

NSURL *BloodInstalledFile(uint64_t index) {
    return [catalog() file:index];
}

NSString *BloodInstalledName(uint64_t index) {
    return [catalog() name:index];
}

static BOOL builtIn(NSString *filename) {
    NSArray *originals = @[
        @"Glass.aiff", @"Ping.aiff", @"Pop.aiff", @"Hero.aiff", @"Basso.aiff", @"Blow.aiff",
        @"Bottle.aiff", @"Frog.aiff", @"Funk.aiff", @"Morse.aiff", @"Purr.aiff", @"Sosumi.aiff",
        @"Submarine.aiff", @"Tink.aiff"
    ];
    return [originals containsObject:filename];
}

static NSString *soundLabel(NSString *filename, NSString *domain) {
    if (!filename.length || [filename hasPrefix:@"."] || [filename.lowercaseString hasPrefix:@"codevisor-"]) return nil;
    if ([domain isEqualToString:SystemDomain] && builtIn(filename)) return nil;
    if (![@[@"aif", @"aiff", @"caf", @"wav"] containsObject:filename.pathExtension.lowercaseString]) return nil;
    if ([filename rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound ||
        [filename rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location != NSNotFound) return nil;

    NSString *base = filename.stringByDeletingPathExtension.precomposedStringWithCanonicalMapping;
    NSString *label = [base stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
    if (!label.length || [label lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > LabelLimit) return nil;
    return label;
}

static uint64_t soundIndex(NSString *domain, NSString *filename) {
    NSString *key = [NSString stringWithFormat:@"%@/%@", domain, filename.precomposedStringWithCanonicalMapping];
    NSData *bytes = [key dataUsingEncoding:NSUTF8StringEncoding];
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(bytes.bytes, (CC_LONG)bytes.length, digest);
    uint64_t value = 0;
    for (size_t i = 0; i < sizeof(value); i++) value = (value << 8) | digest[i];
    return FirstInstalled + value % FirstInstalled;
}

static BOOL trusted(const struct stat *info, BOOL user) {
    if (info->st_mode & 0022) return NO;
    return info->st_uid == geteuid() || (!user && info->st_uid == 0);
}

static int checkedFolder(int fd, BOOL user) {
    if (fd < 0) return -1;
    struct stat info;
    if (!fstat(fd, &info) && S_ISDIR(info.st_mode) && trusted(&info, user)) return fd;
    close(fd);
    return -1;
}

static int openFolder(NSURL *folder, BOOL user) {
    if (!folder.isFileURL) return -1;
    return checkedFolder(open(folder.fileSystemRepresentation, FolderFlags), user);
}

static BOOL safeFile(const struct stat *info, BOOL user) {
    return S_ISREG(info->st_mode) && info->st_nlink == 1 && !(info->st_flags & UF_HIDDEN) &&
        info->st_size > 0 && info->st_size <= FileLimit && trusted(info, user);
}

static BOOL sameFile(const struct stat *left, const struct stat *right) {
    return left->st_dev == right->st_dev && left->st_ino == right->st_ino;
}

static int openSound(int directory, const char *path, BOOL user, struct stat *info) {
    struct stat before;
    if (fstatat(directory, path, &before, AT_SYMLINK_NOFOLLOW) || !safeFile(&before, user)) return -1;
    int fd = openat(directory, path, ReadFlags);
    if (fd < 0) return -1;
    if (!fstat(fd, info) && sameFile(info, &before) && safeFile(info, user)) return fd;
    close(fd);
    return -1;
}

static BloodInstalledSound *entry(int directory, NSURL *folder, NSString *domain, const char *name, uint64_t wanted) {
    NSString *filename = [NSString stringWithUTF8String:name];
    NSString *label = soundLabel(filename, domain);
    if (!label) return nil;
    uint64_t index = soundIndex(domain, filename);
    if (wanted && index != wanted) return nil;

    BOOL user = [domain isEqualToString:UserDomain];
    struct stat info;
    int fd = openSound(directory, name, user, &info);
    if (fd < 0) return nil;
    close(fd);

    NSURL *url = [folder URLByAppendingPathComponent:filename isDirectory:NO];
    NSNumber *hidden = nil;
    if (![url getResourceValue:&hidden forKey:NSURLIsHiddenKey error:NULL] || !hidden || hidden.boolValue) return nil;
    BloodInstalledSound *sound = [BloodInstalledSound new];
    sound.label = label;
    sound.url = url;
    sound.index = index;
    sound.inUserFolder = user;
    return sound;
}

static void collect(NSMutableDictionary<NSNumber *, BloodInstalledSound *> *sounds, NSURL *folder,
                    NSString *domain, uint64_t wanted) {
    int fd = openFolder(folder, [domain isEqualToString:UserDomain]);
    if (fd < 0) return;
    DIR *stream = fdopendir(fd);
    if (!stream) {
        close(fd);
        return;
    }
    struct dirent *item;
    while ((item = readdir(stream))) {
        @autoreleasepool {
            if (item->d_name[0] == '.') continue;
            BloodInstalledSound *sound = entry(dirfd(stream), folder, domain, item->d_name, wanted);
            if (!sound) continue;
            NSNumber *key = @(sound.index);
            BloodInstalledSound *existing = sounds[key];
            if (existing) existing.url = nil;
            else sounds[key] = sound;
        }
    }
    closedir(stream);
}

static NSData *readSound(int directory, const char *path, BOOL user) {
    struct stat before, after;
    int fd = openSound(directory, path, user, &before);
    if (fd < 0) return nil;
    NSMutableData *data = [NSMutableData dataWithLength:(NSUInteger)before.st_size];
    NSUInteger offset = 0;
    while (offset < data.length) {
        ssize_t count = read(fd, (uint8_t *)data.mutableBytes + offset, data.length - offset);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) break;
        offset += (NSUInteger)count;
    }
    BOOL valid = offset == data.length && !fstat(fd, &after) && safeFile(&after, user) &&
        after.st_size == before.st_size && after.st_mtimespec.tv_sec == before.st_mtimespec.tv_sec &&
        after.st_mtimespec.tv_nsec == before.st_mtimespec.tv_nsec;
    close(fd);
    return valid ? data : nil;
}

static int destinationFolder(NSURL *folder) {
    if (!folder.isFileURL) return -1;
    int parent = openFolder(folder.URLByDeletingLastPathComponent, YES);
    if (parent < 0) return -1;
    NSString *component = folder.lastPathComponent;
    const char *name = component.fileSystemRepresentation;
    int fd = openat(parent, name, FolderFlags);
    if (fd < 0 && errno == ENOENT && (!mkdirat(parent, name, 0700) || errno == EEXIST))
        fd = openat(parent, name, FolderFlags);
    close(parent);
    return checkedFolder(fd, YES);
}

static NSString *preparedFilename(NSData *data, NSString *extension) {
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
    NSMutableString *name = [NSMutableString stringWithString:@"Codevisor-Blood-Installed-"];
    for (size_t i = 0; i < sizeof(digest); i++) [name appendFormat:@"%02x", digest[i]];
    [name appendFormat:@".%@", extension.lowercaseString];
    return [name copy];
}

static BOOL writeSound(int fd, NSData *data) {
    NSUInteger offset = 0;
    while (offset < data.length) {
        ssize_t count = write(fd, (const uint8_t *)data.bytes + offset, data.length - offset);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) return NO;
        offset += (NSUInteger)count;
    }
    return YES;
}

static BOOL matchesFile(int folder, const char *name, const struct stat *expected) {
    struct stat current;
    return !fstatat(folder, name, &current, AT_SYMLINK_NOFOLLOW) && sameFile(&current, expected);
}

static BOOL prepare(int folder, NSString *filename, NSData *data) {
    const char *target = filename.fileSystemRepresentation;
    struct stat info;
    if (!fstatat(folder, target, &info, AT_SYMLINK_NOFOLLOW))
        return [readSound(folder, target, YES) isEqualToData:data];
    if (errno != ENOENT) return NO;

    NSString *scratch = [@"." stringByAppendingString:NSUUID.UUID.UUIDString];
    const char *partial = scratch.fileSystemRepresentation;
    int fd = openat(folder, partial, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (fd < 0) return NO;
    BOOL complete = writeSound(fd, data);
    BOOL identified = !fstat(fd, &info);
    BOOL written = complete && identified && safeFile(&info, YES) && info.st_size == (off_t)data.length;
    if (close(fd)) written = NO;
    if (!identified || !matchesFile(folder, partial, &info)) return NO;
    if (written && !renameatx_np(folder, partial, folder, target, RENAME_EXCL))
        return matchesFile(folder, target, &info);
    BOOL raced = written && errno == EEXIST;
    if (matchesFile(folder, partial, &info)) unlinkat(folder, partial, 0);
    return raced && [readSound(folder, target, YES) isEqualToData:data];
}

@implementation BloodSoundCatalog {
    NSURL *_system;
    NSURL *_local;
    NSURL *_user;
}

- (instancetype)initWithSystem:(NSURL *)system local:(NSURL *)local user:(NSURL *)user {
    self = [super init];
    if (!self) return nil;
    _system = system;
    _local = local;
    _user = user;
    return self;
}

- (NSDictionary<NSNumber *, BloodInstalledSound *> *)entries:(uint64_t)wanted {
    NSMutableDictionary *sounds = [NSMutableDictionary dictionary];
    collect(sounds, _system, SystemDomain, wanted);
    collect(sounds, _local, LocalDomain, wanted);
    collect(sounds, _user, UserDomain, wanted);
    return sounds;
}

- (NSArray<NSDictionary *> *)sounds {
    NSMutableArray *rows = [NSMutableArray array];
    for (BloodInstalledSound *sound in [self entries:0].allValues) {
        if (!sound.url) continue;
        [rows addObject:@{@"name": sound.label, @"index": @(sound.index)}];
    }
    [rows sortUsingComparator:^NSComparisonResult(NSDictionary *left, NSDictionary *right) {
        NSComparisonResult order = [left[@"name"] localizedStandardCompare:right[@"name"]];
        return order == NSOrderedSame ? [left[@"index"] compare:right[@"index"]] : order;
    }];
    if (rows.count > ChoiceLimit) return [rows subarrayWithRange:NSMakeRange(0, ChoiceLimit)];
    return [rows copy];
}

- (BloodInstalledSound *)sound:(uint64_t)index {
    if (index < FirstInstalled || index >= 2 * FirstInstalled) return nil;
    BloodInstalledSound *sound = [self entries:index][@(index)];
    return sound.url ? sound : nil;
}

- (NSURL *)file:(uint64_t)index {
    return [self sound:index].url;
}

- (NSString *)name:(uint64_t)index {
    BloodInstalledSound *sound = [self sound:index];
    if (!sound) return nil;
    if (sound.inUserFolder) return sound.url.lastPathComponent;

    NSData *data = readSound(AT_FDCWD, sound.url.fileSystemRepresentation, NO);
    if (!data) return nil;
    NSString *filename = preparedFilename(data, sound.url.pathExtension);
    int folder = destinationFolder(_user);
    if (folder < 0) return nil;
    BOOL ready = prepare(folder, filename, data);
    close(folder);
    return ready ? filename : nil;
}

@end
