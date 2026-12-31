#import <Foundation/Foundation.h>
#include <assert.h>
#include <fcntl.h>
#include <stdlib.h>
#include <sys/stat.h>
#include <unistd.h>

BOOL BloodResetFiles(NSString *home, BOOL menuBar, BOOL erase);

static NSString *Root(void) {
    char path[PATH_MAX];
    assert(realpath(NSTemporaryDirectory().fileSystemRepresentation, path));
    NSString *name = [@(path) stringByAppendingPathComponent:@"BloodReset.XXXXXX"];
    char buffer[PATH_MAX];
    assert([name getFileSystemRepresentation:buffer maxLength:sizeof(buffer)]);
    assert(mkdtemp(buffer));
    return @(buffer);
}

static NSString *Folder(NSString *parent, NSString *name) {
    NSString *folder = [parent stringByAppendingPathComponent:name];
    assert(mkdir(folder.fileSystemRepresentation, 0700) == 0);
    return folder;
}

static NSString *ProfileDirectory(NSString *home) {
    NSString *library = Folder(home, @"Library");
    NSString *support = Folder(library, @"Application Support");
    return Folder(support, @"Codevisor Blood");
}

static NSString *File(NSString *parent, NSString *key) {
    NSString *file = [parent stringByAppendingPathComponent:key];
    int fd = open(file.fileSystemRepresentation, O_WRONLY | O_CREAT | O_EXCL, 0600);
    assert(fd >= 0);
    if (![key hasSuffix:@".lock"]) assert(write(fd, "fixture", 7) == 7);
    assert(!close(fd));
    return file;
}

static BOOL Exists(NSString *path) {
    return [NSFileManager.defaultManager fileExistsAtPath:path];
}

static void VerifyProfiles(NSString *base) {
    NSString *home = Folder(base, @"test");
    assert(BloodResetFiles(home, NO, YES));
    assert(!Exists([home stringByAppendingPathComponent:@"Library"]));
    NSString *profile = ProfileDirectory(home);
    NSMutableArray *owned = [NSMutableArray array];
    for (NSString *key in @[
        @"composer-drafts", @"plugin-consent", @"sidebar-selection", @"sidebar-sync", @"lan-preference",
        @"project-defaults", @"model-defaults", @"general-preferences", @"model-picker", @"project-stars",
        @"workspace-pins", @"workspace-sections", @"feed-position", @"machine-keys"
    ]) [owned addObject:File(profile, [key stringByAppendingString:@".json"])];
    [owned addObject:File(profile, @"sidebar-sync.json.lock")];
    [owned addObject:File(profile, @"lan-preference.json.lock")];
    [owned addObject:File(profile, [@"project-stars.json." stringByAppendingString:NSUUID.UUID.UUIDString])];
    NSString *attachments = Folder(profile, @"Draft Attachments");
    NSString *token = [@"" stringByPaddingToLength:64 withString:@"e" startingAtIndex:0];
    [owned addObject:File(attachments, [token stringByAppendingString:@".blob"])];
    NSString *swift = Folder(profile.stringByDeletingLastPathComponent, @"Codevisor");
    NSArray *kept = @[
        File(attachments, @"photo.blob"), File(profile, @"foreign.json"), File(profile, @"composer-drafts.json.bak"),
        File(swift, @"composer-drafts.json"), File(home, @"project.txt"),
        File(Folder(home, @".codevisor"), @"server-port.json")
    ];
    assert(BloodResetFiles(home, NO, NO));
    for (NSString *path in owned) assert(Exists(path));
    assert(BloodResetFiles(home, NO, YES));
    for (NSString *path in owned) assert(!Exists(path));
    for (NSString *path in kept) assert(Exists(path));
    assert(BloodResetFiles(home, NO, YES));
    assert(BloodResetFiles(home, YES, YES));
    NSString *path = [profile stringByAppendingPathComponent:@"general-preferences.json"];
    NSData *prefs = [NSData dataWithContentsOfFile:path];
    NSDictionary *expected = @{@"menu_bar":@YES, @"ask_quit":@YES, @"ask_working":@YES, @"appearance":@"system"};
    assert([expected isEqual:[NSJSONSerialization JSONObjectWithData:prefs options:0 error:NULL]]);
    struct stat info;
    assert(!stat(path.fileSystemRepresentation, &info) && (info.st_mode & 07777) == 0600);
}

static void VerifyLimits(NSString *base) {
    NSString *home = Folder(base, @"limits");
    NSString *folder = ProfileDirectory(home);
    NSString *other = File(home, @"separate");
    NSString *mine = File(folder, @"plugin-consent.json");
    NSString *path = [folder stringByAppendingPathComponent:@"workspace-pins.json"];
    const char *target = path.fileSystemRepresentation;
    assert(!symlink(other.fileSystemRepresentation, target));
    assert(!BloodResetFiles(home, NO, YES));
    assert(Exists(mine) && Exists(other));
    assert(!unlink(target));
    assert(!link(other.fileSystemRepresentation, target));
    assert(!BloodResetFiles(home, NO, YES));
    assert(Exists(mine) && Exists(other));
    assert(!unlink(target));
    assert(!chmod(mine.fileSystemRepresentation, 0644));
    assert(!BloodResetFiles(home, NO, YES));
    assert(!chmod(mine.fileSystemRepresentation, 0600));
    assert(!chmod(folder.fileSystemRepresentation, 0755));
    assert(!BloodResetFiles(home, NO, YES));
    assert(!chmod(folder.fileSystemRepresentation, 0700));
    NSString *draft = [folder stringByAppendingPathComponent:@"Draft Attachments"];
    assert(!symlink(home.fileSystemRepresentation, draft.fileSystemRepresentation));
    assert(!BloodResetFiles(home, NO, YES));
    assert(Exists(mine) && Exists(other));
    assert(!unlink(draft.fileSystemRepresentation));
    NSString *alias = [base stringByAppendingPathComponent:@"alias"];
    assert(!symlink(home.fileSystemRepresentation, alias.fileSystemRepresentation));
    assert(!BloodResetFiles(alias, NO, YES));
    assert(Exists(mine));
    NSString *lock = File(folder, @"sidebar-sync.json.lock");
    int fd = open(lock.fileSystemRepresentation, O_RDONLY | O_EXLOCK | O_NONBLOCK);
    assert(fd >= 0);
    assert(!BloodResetFiles(home, NO, YES));
    assert(Exists(mine) && Exists(lock));
    assert(!close(fd));
    assert(BloodResetFiles(home, NO, YES));
    assert(!Exists(mine) && !Exists(lock));
    assert(Exists(other));
}

int main(void) {
    @autoreleasepool {
        NSString *base = Root();
        VerifyProfiles(base);
        VerifyLimits(base);
        assert([NSFileManager.defaultManager removeItemAtPath:base error:NULL]);
    }
    return 0;
}
