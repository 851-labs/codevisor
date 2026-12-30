#import "notification_sounds.h"
#import <AVFoundation/AVFoundation.h>
#import <AppKit/AppKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <stdio.h>
#include <sys/stat.h>
#include <sys/xattr.h>
#include <unistd.h>

enum { TooLong = 1, Unreadable = 2, Full = 3, Importing = 4, SoundLimit = 64, LabelLimit = 128 };
static const uint64_t FirstCustom = 100000000000000ULL;
static const uint64_t LastCustom = 999999999999999ULL;
static const char *SoundLabel = "com.851labs.Codevisor.Blood.SoundName";

static BOOL regular(NSURL *file, BOOL imported) {
    struct stat st;
    if (!file.isFileURL || lstat(file.fileSystemRepresentation, &st) || !S_ISREG(st.st_mode)) return NO;
    if (imported && (st.st_nlink != 1 || st.st_uid != geteuid() || (st.st_mode & 0022))) return NO;
    return st.st_size > 0 && st.st_size <= 32 * 1024 * 1024;
}

static BOOL usableFolder(NSURL *folder) {
    struct stat st;
    if (!folder.isFileURL || lstat(folder.fileSystemRepresentation, &st)) return NO;
    return S_ISDIR(st.st_mode) && st.st_uid == geteuid() && !(st.st_mode & 0022) &&
        [folder.path isEqualToString:folder.URLByResolvingSymlinksInPath.path];
}

static NSString *label(NSString *text) {
    if (!text.length || [text lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > LabelLimit) return nil;
    if ([text rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound ||
        [text rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location != NSNotFound) return nil;
    NSString *name = [text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
    return name.length ? name : nil;
}

static NSString *readLabel(NSURL *file) {
    char bytes[LabelLimit];
    ssize_t length = getxattr(file.fileSystemRepresentation, SoundLabel, bytes, sizeof(bytes), 0, XATTR_NOFOLLOW);
    if (length <= 0) return nil;
    return label([[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding]);
}

static uint64_t convertSound(NSURL *source, NSURL *out) {
    AVAudioFile *input = [[AVAudioFile alloc] initForReading:source error:NULL];
    AVAudioFormat *format = input.processingFormat;
    double rate = format.sampleRate;
    if (!input || input.length <= 0 || !isfinite(rate) || rate < 8000 || rate > 192000 ||
        format.channelCount < 1 || format.channelCount > 2) return Unreadable;
    if (input.length > rate * 5) return TooLong;
    NSDictionary *settings = @{
        AVFormatIDKey: @(kAudioFormatLinearPCM), AVSampleRateKey: @(rate),
        AVNumberOfChannelsKey: @(format.channelCount), AVLinearPCMBitDepthKey: @16,
        AVLinearPCMIsFloatKey: @NO, AVLinearPCMIsBigEndianKey: @NO, AVLinearPCMIsNonInterleaved: @NO
    };
    AVAudioFile *output = [[AVAudioFile alloc] initForWriting:out settings:settings error:NULL];
    AVAudioPCMBuffer *buffer = [[AVAudioPCMBuffer alloc] initWithPCMFormat:format frameCapacity:8192];
    if (!output || !buffer) return Unreadable;
    AVAudioFramePosition samples = 0;
    while (samples < input.length) {
        if (![input readIntoBuffer:buffer error:NULL]) return Unreadable;
        if (!buffer.frameLength) break;
        samples += buffer.frameLength;
        if (samples > rate * 5) return TooLong;
        if (![output writeFromBuffer:buffer error:NULL]) return Unreadable;
        if (buffer.frameLength < buffer.frameCapacity) break;
    }
    [output close];
    return samples > 0 ? 0 : Unreadable;
}

@implementation BloodSoundLibrary {
    NSURL *_folder;
    NSString *_prefix;
}

+ (instancetype)current {
    NSURL *library = [NSFileManager.defaultManager URLsForDirectory:NSLibraryDirectory inDomains:NSUserDomainMask].firstObject;
    NSURL *sounds = [library URLByAppendingPathComponent:@"Sounds" isDirectory:YES];
    return [[self alloc] initWithFolder:sounds identifier:NSBundle.mainBundle.bundleIdentifier];
}

- (instancetype)initWithFolder:(NSURL *)folder identifier:(NSString *)identifier {
    self = [super init];
    if (!self || !folder.isFileURL || !identifier.length || [identifier containsString:@"/"]) return nil;
    _folder = folder;
    _prefix = [NSString stringWithFormat:@"Codevisor-%@-Sound-", identifier];
    return self;
}

- (NSURL *)destination:(uint64_t)index {
    if (index < FirstCustom || index > LastCustom) return nil;
    NSString *file = [NSString stringWithFormat:@"%@%llu.caf", _prefix, index];
    return [_folder URLByAppendingPathComponent:file];
}

- (NSURL *)file:(uint64_t)index {
    NSURL *url = [self destination:index];
    if (!url || !usableFolder(_folder) || !regular(url, YES) || !readLabel(url)) return nil;
    return url;
}

- (NSArray<NSDictionary *> *)sounds {
    if (!usableFolder(_folder)) return @[];
    NSArray *names = [NSFileManager.defaultManager contentsOfDirectoryAtPath:_folder.path error:NULL];
    NSMutableArray *result = [NSMutableArray array];
    for (NSString *name in names) {
        if (![name hasPrefix:_prefix] || name.length != _prefix.length + 19) continue;
        uint64_t index = [name substringFromIndex:_prefix.length].longLongValue;
        NSURL *file = [self file:index];
        if (![file.lastPathComponent isEqualToString:name]) continue;
        NSString *title = readLabel(file);
        if (title) [result addObject:@{@"name": title, @"index": @(index)}];
        if (result.count == SoundLimit) break;
    }
    [result sortUsingComparator:^NSComparisonResult(NSDictionary *left, NSDictionary *right) {
        NSComparisonResult order = [left[@"name"] localizedStandardCompare:right[@"name"]];
        return order == NSOrderedSame ? [left[@"index"] compare:right[@"index"]] : order;
    }];
    return result;
}

- (uint64_t)add:(NSURL *)source {
    if (!regular(source, NO)) return Unreadable;
    NSFileManager *manager = NSFileManager.defaultManager;
    if (![manager createDirectoryAtURL:_folder withIntermediateDirectories:YES attributes:nil error:NULL] ||
        !usableFolder(_folder)) return Unreadable;
    NSArray *existing = self.sounds;
    if (existing.count >= SoundLimit) return Full;
    NSString *base = label(source.URLByDeletingPathExtension.lastPathComponent);
    if (!base || [base lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > LabelLimit - 4) base = @"Sound";
    NSString *title = base;
    NSArray *titles = [existing valueForKey:@"name"];
    for (int suffix = 2; [titles containsObject:title]; suffix++)
        title = [NSString stringWithFormat:@"%@ %d", base, suffix];
    NSURL *scratch = [_folder URLByAppendingPathComponent:NSUUID.UUID.UUIDString isDirectory:YES];
    if (![manager createDirectoryAtURL:scratch withIntermediateDirectories:NO
                             attributes:@{NSFilePosixPermissions: @0700} error:NULL]) return Unreadable;
    NSURL *staged = [scratch URLByAppendingPathComponent:@"clip.caf"];
    @try {
        uint64_t error = convertSound(source, staged);
        if (error) return error;
        uint64_t random;
        arc4random_buf(&random, sizeof(random));
        uint64_t index = FirstCustom + random % (LastCustom - FirstCustom + 1);
        NSURL *target = [self destination:index];
        const char *path = staged.fileSystemRepresentation;
        NSData *bytes = [title dataUsingEncoding:NSUTF8StringEncoding];
        if (chmod(path, 0600) || setxattr(path, SoundLabel, bytes.bytes, bytes.length, 0, XATTR_CREATE | XATTR_NOFOLLOW) ||
            !usableFolder(_folder) || renamex_np(path, target.fileSystemRepresentation, RENAME_EXCL)) return Unreadable;
        return index;
    } @catch (NSException *exception) {
        return Unreadable;
    } @finally {
        unlink(staged.fileSystemRepresentation);
        rmdir(scratch.fileSystemRepresentation);
    }
}

- (BOOL)remove:(uint64_t)index {
    NSURL *url = [self file:index];
    return url && unlink(url.fileSystemRepresentation) == 0;
}

@end

static uint64_t result;

static uint64_t pickSound(void) {
    if (result == Importing || NSApp.modalWindow) return Importing;
    NSOpenPanel *panel = NSOpenPanel.openPanel;
    panel.allowedContentTypes = @[UTTypeAudio];
    panel.allowsMultipleSelection = NO;
    panel.canChooseDirectories = NO;
    panel.message = @"Choose a notification sound up to five seconds long.";
    panel.prompt = @"Add Sound";
    if ([panel runModal] != NSModalResponseOK || !panel.URL) return 0;
    result = Importing;
    NSURL *source = panel.URL;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        BOOL scoped = [source startAccessingSecurityScopedResource];
        uint64_t code = [BloodSoundLibrary.current add:source];
        if (scoped) [source stopAccessingSecurityScopedResource];
        dispatch_async(dispatch_get_main_queue(), ^{ result = code ?: Unreadable; });
    });
    return Importing;
}

uint64_t BloodSoundPanel(uint64_t operation, uint64_t index, uint8_t *buffer, uint64_t capacity) {
    if (!NSThread.isMainThread || !NSApp) return 0;
    if (operation == 1) {
        NSArray *rows = BloodSoundLibrary.current.sounds;
        if (!rows || !buffer) return 0;
        NSData *data = [NSJSONSerialization dataWithJSONObject:rows options:0 error:NULL];
        if (!data.length || data.length > capacity) return 0;
        [data getBytes:buffer length:data.length];
        return data.length;
    }
    if (operation == 2) return pickSound();
    if (operation == 3) return result;
    if (operation == 4 && result != Importing) return [BloodSoundLibrary.current remove:index];
    return 0;
}
