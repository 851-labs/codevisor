#import "../sound_catalog.h"
#include <assert.h>
#include <sys/stat.h>
#include <unistd.h>

static NSURL *folder(NSURL *parent, NSString *name) {
    NSURL *url = [parent URLByAppendingPathComponent:name isDirectory:YES];
    NSDictionary *attributes = @{NSFilePosixPermissions: @0700};
    assert([NSFileManager.defaultManager createDirectoryAtURL:url withIntermediateDirectories:NO
                                                 attributes:attributes error:NULL]);
    return url;
}

static NSURL *sample(NSURL *parent, NSString *name, NSString *contents) {
    NSURL *url = [parent URLByAppendingPathComponent:name isDirectory:NO];
    NSData *data = [contents dataUsingEncoding:NSUTF8StringEncoding];
    assert([data writeToURL:url options:NSDataWritingWithoutOverwriting error:NULL]);
    assert(chmod(url.fileSystemRepresentation, 0600) == 0);
    return url;
}

static uint64_t indexFor(BloodSoundCatalog *catalog, NSURL *file) {
    for (NSDictionary *row in catalog.sounds) {
        uint64_t index = [row[@"index"] unsignedLongLongValue];
        if ([[catalog file:index].path isEqualToString:file.path]) return index;
    }
    assert(0);
    return 0;
}

static void testDomains(NSURL *root) {
    NSURL *system = folder(root, @"System");
    NSURL *local = folder(root, @"Local");
    NSURL *user = folder(root, @"User");
    BloodSoundCatalog *catalog = [[BloodSoundCatalog alloc] initWithSystem:system local:local user:user];
    sample(system, @"Glass.aiff", @"original");
    sample(system, @"Tink.aiff", @"original");
    NSURL *glass = sample(user, @"Glass.aiff", @"personal");
    NSURL *first = sample(system, @"Tone 2.WAV", @"system");
    NSURL *second = sample(local, @"Tone 2.WAV", @"local");
    NSURL *third = sample(user, @"Tone 2.WAV", @"user");
    sample(local, @"Tone 10.caf", @"ten");
    sample(system, @"Glass.aif", @"alternate");

    NSArray *rows = catalog.sounds;
    NSArray *labels = @[@"Glass", @"Glass", @"Tone 2", @"Tone 2", @"Tone 2", @"Tone 10"];
    assert([[rows valueForKey:@"name"] isEqualToArray:labels]);
    NSMutableSet *indices = [NSMutableSet set];
    for (NSDictionary *row in rows) {
        assert(row.count == 2 && [row[@"index"] isKindOfClass:NSNumber.class]);
        uint64_t index = [row[@"index"] unsignedLongLongValue];
        assert(index >= 1000000000000000ULL && index <= 1999999999999999ULL);
        [indices addObject:row[@"index"]];
    }
    assert(indices.count == rows.count);
    assert([[catalog name:indexFor(catalog, glass)] isEqualToString:@"Glass.aiff"]);
    assert([NSFileManager.defaultManager contentsOfDirectoryAtPath:user.path error:NULL].count == 2);

    uint64_t systemIndex = indexFor(catalog, first);
    uint64_t localIndex = indexFor(catalog, second);
    uint64_t userIndex = indexFor(catalog, third);
    assert(systemIndex != localIndex && systemIndex != userIndex && localIndex != userIndex);
    sample(local, @"A.wav", @"earlier");
    NSURL *moved = folder(root, @"Other user");
    sample(moved, @"Tone 2.WAV", @"replacement");
    BloodSoundCatalog *again = [[BloodSoundCatalog alloc] initWithSystem:system local:local user:moved];
    assert([[again file:systemIndex].path isEqualToString:first.path]);
    assert([[again file:localIndex].path isEqualToString:second.path]);
    assert([[again name:userIndex] isEqualToString:@"Tone 2.WAV"]);
    assert(![again file:0] && ![again name:14] && ![again file:999999999999999ULL]);
    assert(![again file:2000000000000000ULL] && ![again name:UINT64_MAX]);
}

static void testFiltering(NSURL *root) {
    NSURL *user = folder(root, @"Filter");
    BloodSoundCatalog *catalog = [[BloodSoundCatalog alloc] initWithSystem:nil local:nil user:user];
    sample(user, @"Codevisor-Alert.wav", @"prepared");
    sample(user, @"Codevisor-com.851labs.Codevisor.Blood-Sound-123456789012345.caf", @"imported");
    sample(user, @".secret.wav", @"hidden");
    sample(user, @"Skip.mp3", @"unsupported");
    sample(user, @"Control\nname.wav", @"newline");
    sample(user, @"   .wav", @"blank");
    sample(user, @"Empty.aiff", @"");
    sample(folder(user, @"Nested.caf"), @"Nested.wav", @"nested");

    NSURL *hidden = sample(user, @"Invisible.caf", @"hidden");
    assert(chflags(hidden.fileSystemRepresentation, UF_HIDDEN) == 0);
    NSURL *writable = sample(user, @"Shared.wav", @"unsafe");
    assert(chmod(writable.fileSystemRepresentation, 0666) == 0);
    NSURL *large = sample(user, @"Large.wav", @"large");
    assert(truncate(large.fileSystemRepresentation, 32 * 1024 * 1024 + 1) == 0);
    NSURL *fifo = [user URLByAppendingPathComponent:@"Pipe.wav"];
    assert(mkfifo(fifo.fileSystemRepresentation, 0600) == 0);
    NSURL *linked = sample(user, @"Hard link.aif", @"link");
    NSURL *alias = [user URLByAppendingPathComponent:@"Alias.aif"];
    assert(link(linked.fileSystemRepresentation, alias.fileSystemRepresentation) == 0);

    NSString *limit = [@"" stringByPaddingToLength:64 withString:@"ø" startingAtIndex:0];
    sample(user, [limit stringByAppendingString:@"X.wav"], @"too long");
    NSURL *valid = sample(user, [limit stringByAppendingString:@".wav"], @"valid");
    NSArray *rows = catalog.sounds;
    assert(rows.count == 1 && [rows.firstObject[@"name"] isEqualToString:limit]);

    uint64_t index = [rows.firstObject[@"index"] unsignedLongLongValue];
    NSURL *outside = sample(root, @"Elsewhere.wav", @"outside");
    assert(unlink(valid.fileSystemRepresentation) == 0);
    assert(symlink(outside.fileSystemRepresentation, valid.fileSystemRepresentation) == 0);
    assert(![catalog file:index] && ![catalog name:index] && !catalog.sounds.count);
}

static void testPreparation(NSURL *root) {
    NSURL *local = folder(root, @"Library");
    NSURL *user = [root URLByAppendingPathComponent:@"Sounds" isDirectory:YES];
    BloodSoundCatalog *catalog = [[BloodSoundCatalog alloc] initWithSystem:nil local:local user:user];
    NSURL *source = sample(local, @"Bell one.AIFF", @"original");
    uint64_t index = indexFor(catalog, source);
    NSFileManager *manager = NSFileManager.defaultManager;
    assert(![manager fileExistsAtPath:user.path]);

    NSString *name = [catalog name:index];
    assert([name hasPrefix:@"Codevisor-"] && [name.pathExtension isEqualToString:@"aiff"]);
    assert([name isEqualToString:name.lastPathComponent]);
    NSURL *copy = [user URLByAppendingPathComponent:name];
    NSData *original = [NSData dataWithContentsOfURL:source];
    assert([original isEqualToData:[NSData dataWithContentsOfURL:copy]]);
    assert([[catalog name:index] isEqualToString:name] && catalog.sounds.count == 1);
    assert([manager contentsOfDirectoryAtPath:user.path error:NULL].count == 1);

    assert(unlink(copy.fileSystemRepresentation) == 0);
    assert(symlink(source.fileSystemRepresentation, copy.fileSystemRepresentation) == 0);
    assert(![catalog name:index]);
    struct stat info;
    assert(!lstat(copy.fileSystemRepresentation, &info) && S_ISLNK(info.st_mode));
    assert(unlink(copy.fileSystemRepresentation) == 0);
    sample(user, name, @"conflict");
    assert(![catalog name:index]);
    assert([[NSString stringWithContentsOfURL:copy encoding:NSUTF8StringEncoding error:NULL] isEqualToString:@"conflict"]);
    assert([original isEqualToData:[NSData dataWithContentsOfURL:source]]);

    assert(unlink(source.fileSystemRepresentation) == 0);
    assert(![catalog file:index] && ![catalog name:index]);
    sample(local, source.lastPathComponent, @"updated");
    NSString *updated = [catalog name:index];
    assert(updated && ![updated isEqualToString:name]);
    NSURL *next = [user URLByAppendingPathComponent:updated];
    assert([[NSData dataWithContentsOfURL:source] isEqualToData:[NSData dataWithContentsOfURL:next]]);
    assert([manager contentsOfDirectoryAtPath:user.path error:NULL].count == 2);
}

static void testUnsafeFolders(NSURL *root) {
    NSURL *system = folder(root, @"Sources");
    NSURL *source = sample(system, @"Extra.wav", @"audio");
    NSURL *target = folder(root, @"Target");
    sample(target, @"Other.wav", @"outside");
    NSURL *alias = [root URLByAppendingPathComponent:@"Redirect" isDirectory:YES];
    assert(symlink(target.fileSystemRepresentation, alias.fileSystemRepresentation) == 0);
    BloodSoundCatalog *catalog = [[BloodSoundCatalog alloc] initWithSystem:system local:nil user:alias];
    uint64_t index = indexFor(catalog, source);
    assert(catalog.sounds.count == 1 && ![catalog name:index]);
    NSURL *nested = [alias URLByAppendingPathComponent:@"Sounds" isDirectory:YES];
    BloodSoundCatalog *redirect = [[BloodSoundCatalog alloc] initWithSystem:system local:nil user:nested];
    assert(![redirect name:index]);
    assert([NSFileManager.defaultManager contentsOfDirectoryAtPath:target.path error:NULL].count == 1);

    assert(chmod(target.fileSystemRepresentation, 0777) == 0);
    BloodSoundCatalog *shared = [[BloodSoundCatalog alloc] initWithSystem:system local:nil user:target];
    assert(shared.sounds.count == 1 && ![shared name:index]);
    assert([NSFileManager.defaultManager contentsOfDirectoryAtPath:target.path error:NULL].count == 1);
}

static void testLimit(NSURL *root) {
    NSURL *user = folder(root, @"Many");
    BloodSoundCatalog *catalog = [[BloodSoundCatalog alloc] initWithSystem:nil local:nil user:user];
    NSURL *last = sample(user, @"Tone 193.wav", @"last");
    uint64_t index = indexFor(catalog, last);
    for (int i = 192; i > 0; i--)
        sample(user, [NSString stringWithFormat:@"Tone %d.wav", i], @"tone");
    NSArray *rows = catalog.sounds;
    assert(rows.count == 192);
    assert([rows.firstObject[@"name"] isEqualToString:@"Tone 1"]);
    assert([rows.lastObject[@"name"] isEqualToString:@"Tone 192"]);
    assert([[catalog file:index].path isEqualToString:last.path]);
}

int main(void) {
    @autoreleasepool {
        char path[PATH_MAX];
        assert(realpath(NSTemporaryDirectory().fileSystemRepresentation, path));
        NSURL *base = [NSURL fileURLWithFileSystemRepresentation:path isDirectory:YES relativeToURL:nil];
        NSURL *root = folder(base, NSUUID.UUID.UUIDString);
        @try {
            testDomains(root);
            testFiltering(root);
            testPreparation(root);
            testUnsafeFolders(root);
            testLimit(root);
        } @finally {
            [NSFileManager.defaultManager removeItemAtURL:root error:NULL];
        }
    }
}
