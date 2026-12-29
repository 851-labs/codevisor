#import <Foundation/Foundation.h>
#import <Security/Security.h>
#include <errno.h>
#include <fcntl.h>
#include <fts.h>
#include <limits.h>
#include <mach-o/loader.h>
#include <sys/stat.h>
#include <unistd.h>

static NSString *const AppIdentifier = @"com.851labs.Codevisor.Blood";
static const SecCSFlags StaticChecks = kSecCSNoNetworkAccess | kSecCSStrictValidate | kSecCSRestrictSymlinks;
static const int BinaryOpenFlags = O_RDONLY | O_CLOEXEC | O_NOFOLLOW_ANY | O_NONBLOCK;

typedef struct {
    char path[PATH_MAX];
    struct stat file;
} BinarySnapshot;

static BOOL VerifyPackage(SecCodeRef caller, NSString *contents);

__attribute__((visibility("hidden")))
BOOL BloodVerifyReader(NSString *contents) {
    @autoreleasepool {
        if (![contents isKindOfClass:NSString.class] || ![contents hasPrefix:@"/"]) return NO;
        if (![contents hasSuffix:@"/Contents"]) return NO;

        SecCodeRef caller = NULL;
        if (SecCodeCopySelf(kSecCSDefaultFlags, &caller) != errSecSuccess) return NO;
        BOOL valid = VerifyPackage(caller, contents);
        CFRelease(caller);
        return valid;
    }
}

static NSURL *CallerLocation(SecCodeRef caller) {
    CFURLRef path = NULL;
    if (SecCodeCopyPath(caller, kSecCSDefaultFlags, &path) != errSecSuccess) return nil;
    return (__bridge_transfer NSURL *)path;
}

static BOOL IsTeamIdentifier(NSString *team) {
    if (![team isKindOfClass:NSString.class] || team.length != 10) return NO;
    NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:@"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"];
    return [team rangeOfCharacterFromSet:allowed.invertedSet].location == NSNotFound;
}

static SecRequirementRef CreateRequirement(NSString *identifier, NSString *team) {
    NSString *rule = [NSString stringWithFormat:
        @"anchor apple generic and identifier \"%@\" "
         "and certificate 1[field.1.2.840.113635.100.6.2.6] exists "
         "and certificate leaf[field.1.2.840.113635.100.6.1.13] exists", identifier];
    if (team) {
        if (!IsTeamIdentifier(team)) return NULL;
        rule = [rule stringByAppendingFormat:@" and certificate leaf[subject.OU] = \"%@\"", team];
    }

    SecRequirementRef requirement = NULL;
    OSStatus status = SecRequirementCreateWithString((__bridge CFStringRef)rule, kSecCSDefaultFlags, &requirement);
    if (status != errSecSuccess) return NULL;
    return requirement;
}

static NSDictionary *HardenedSignature(SecStaticCodeRef code) {
    CFDictionaryRef information = NULL;
    if (SecCodeCopySigningInformation(code, kSecCSSigningInformation, &information) != errSecSuccess) return nil;
    NSDictionary *signature = (__bridge_transfer NSDictionary *)information;
    NSNumber *flags = signature[(__bridge NSString *)kSecCodeInfoFlags];
    if (![flags isKindOfClass:NSNumber.class]) return nil;
    if (!(flags.unsignedIntValue & kSecCodeSignatureRuntime)) return nil;
    if (flags.unsignedIntValue & kSecCodeSignatureAdhoc) return nil;
    return signature;
}

static NSDictionary *VerifiedCaller(SecCodeRef caller) {
    SecRequirementRef requirement = CreateRequirement(AppIdentifier, nil);
    if (!requirement) return nil;
    OSStatus status = SecCodeCheckValidity(caller, kSecCSNoNetworkAccess, requirement);
    CFRelease(requirement);
    if (status != errSecSuccess) return nil;

    NSDictionary *signature = HardenedSignature(caller);
    NSDictionary *plist = signature[(__bridge NSString *)kSecCodeInfoPList];
    if (![plist isKindOfClass:NSDictionary.class]) return nil;
    if (![AppIdentifier isEqual:plist[@"CFBundleIdentifier"]]) return nil;
    if (!IsTeamIdentifier(signature[(__bridge NSString *)kSecCodeInfoTeamIdentifier])) return nil;
    return signature;
}

static BOOL ContainsOnlyFilesAndDirectories(FTS *tree, dev_t device) {
    for (;;) {
        errno = 0;
        FTSENT *entry = fts_read(tree);
        if (!entry) return errno == 0;
        if (entry->fts_info != FTS_D && entry->fts_info != FTS_DP && entry->fts_info != FTS_F) return NO;
        if (entry->fts_statp->st_dev != device) return NO;
    }
}

static BOOL IsPhysicalBundle(NSString *bundle) {
    char path[PATH_MAX];
    if (![bundle getFileSystemRepresentation:path maxLength:sizeof(path)]) return NO;
    int directory = open(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW_ANY);
    if (directory < 0) return NO;
    struct stat root;
    int result = fstat(directory, &root);
    close(directory);
    if (result != 0) return NO;

    char *paths[] = { path, NULL };
    FTS *tree = fts_open(paths, FTS_PHYSICAL | FTS_NOCHDIR | FTS_XDEV, NULL);
    if (!tree) return NO;
    BOOL valid = ContainsOnlyFilesAndDirectories(tree, root.st_dev);
    return fts_close(tree) == 0 && valid;
}

static BOOL CheckSignature(SecStaticCodeRef code, SecCSFlags flags, SecRequirementRef requirement,
                           NSString *team, NSData *callerHash) {
    if (SecStaticCodeCheckValidity(code, flags, requirement) != errSecSuccess) return NO;
    NSDictionary *signature = HardenedSignature(code);
    if (![team isEqual:signature[(__bridge NSString *)kSecCodeInfoTeamIdentifier]]) return NO;
    if (callerHash && ![callerHash isEqual:signature[(__bridge NSString *)kSecCodeInfoUnique]]) return NO;
    return YES;
}

static BOOL CheckStaticCode(NSURL *location, SecRequirementRef requirement,
                            NSString *team, NSData *callerHash) {
    SecStaticCodeRef code = NULL;
    OSStatus status = SecStaticCodeCreateWithPath((__bridge CFURLRef)location, kSecCSDefaultFlags, &code);
    if (status != errSecSuccess) return NO;

    SecCSFlags flags = StaticChecks | kSecCSCheckAllArchitectures;
    if (callerHash) flags |= kSecCSCheckNestedCode;
    BOOL valid = CheckSignature(code, flags, requirement, team, callerHash);
    CFRelease(code);
    return valid;
}

static BOOL IsUnchanged(const BinarySnapshot *snapshot) {
    int fd = open(snapshot->path, BinaryOpenFlags);
    if (fd < 0) return NO;
    struct stat current;
    int result = fstat(fd, &current);
    close(fd);
    if (result != 0) return NO;

    const struct stat *original = &snapshot->file;
    return current.st_dev == original->st_dev && current.st_ino == original->st_ino
        && current.st_size == original->st_size && current.st_mode == original->st_mode
        && current.st_ctimespec.tv_sec == original->st_ctimespec.tv_sec
        && current.st_ctimespec.tv_nsec == original->st_ctimespec.tv_nsec;
}

static BOOL IsRegularBinary(int fd, uint32_t kind, struct stat *file) {
    if (fstat(fd, file) != 0 || !S_ISREG(file->st_mode)) return NO;
    if (file->st_nlink != 1 || !(file->st_mode & S_IXUSR)) return NO;
    struct mach_header_64 header;
    if (pread(fd, &header, sizeof(header), 0) != sizeof(header)) return NO;
    return header.magic == MH_MAGIC_64 && header.filetype == kind && header.cputype == CPU_TYPE_ARM64;
}

static BOOL VerifyBinary(BinarySnapshot *snapshot, NSString *path, NSString *identifier, NSString *team,
                         uint32_t kind, NSURL *location, NSData *callerHash) {
    if (![path getFileSystemRepresentation:snapshot->path maxLength:sizeof(snapshot->path)]) return NO;
    int fd = open(snapshot->path, BinaryOpenFlags);
    if (fd < 0) return NO;

    if (!location) location = [NSURL fileURLWithPath:path isDirectory:NO];
    SecRequirementRef requirement = CreateRequirement(identifier, team);
    BOOL valid = requirement && IsRegularBinary(fd, kind, &snapshot->file)
        && CheckStaticCode(location, requirement, team, callerHash);
    if (requirement) CFRelease(requirement);
    close(fd);
    return valid;
}

static BOOL VerifyPackage(SecCodeRef caller, NSString *contents) {
    NSURL *bundle = CallerLocation(caller);
    if (!bundle.isFileURL || ![bundle.path hasPrefix:@"/"]) return NO;
    NSString *directory = [bundle.path stringByAppendingPathComponent:@"Contents"];
    if (![directory isEqualToString:contents]) return NO;

    NSDictionary *signature = VerifiedCaller(caller);
    if (!signature || !IsPhysicalBundle(bundle.path)) return NO;
    NSString *team = signature[(__bridge NSString *)kSecCodeInfoTeamIdentifier];
    NSData *callerHash = signature[(__bridge NSString *)kSecCodeInfoUnique];
    if (![callerHash isKindOfClass:NSData.class] || !callerHash.length) return NO;

    NSURL *main = signature[(__bridge NSString *)kSecCodeInfoMainExecutable];
    if (![main isKindOfClass:NSURL.class] || !main.isFileURL) return NO;
    NSString *macOS = [directory stringByAppendingPathComponent:@"MacOS"];
    if (![main.path.stringByDeletingLastPathComponent isEqualToString:macOS]) return NO;

    NSString *reader = [directory stringByAppendingPathComponent:@"Helpers/CodevisorReader"];
    NSString *imaging = [directory stringByAppendingPathComponent:@"Frameworks/BloodImaging.node"];
    NSString *readerID = [AppIdentifier stringByAppendingString:@".Reader"];
    NSString *imagingID = [AppIdentifier stringByAppendingString:@".Imaging"];
    BinarySnapshot appFile, readerFile, imagingFile;
    if (!VerifyBinary(&appFile, main.path, AppIdentifier, team, MH_EXECUTE, bundle, callerHash)) return NO;
    if (!VerifyBinary(&readerFile, reader, readerID, team, MH_EXECUTE, nil, nil)) return NO;
    if (!VerifyBinary(&imagingFile, imaging, imagingID, team, MH_BUNDLE, nil, nil)) return NO;
    return IsUnchanged(&appFile) && IsUnchanged(&readerFile) && IsUnchanged(&imagingFile);
}
