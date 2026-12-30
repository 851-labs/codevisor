#import "../video_pane.m"
#include <assert.h>
#include <math.h>
#include <pthread.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

@interface VideoTestWindow : NSObject
@property(nonatomic, strong) NSView *contentView;
@end

@implementation VideoTestWindow
@end

static VideoTestWindow *first;
static VideoTestWindow *second;
static const float rect[] = {0, 0, 600, 480, 0, 0, 600, 480};
static const uint8_t emptyMovie[] = {
    0, 0, 0, 20, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm', 0, 0, 0, 0, 'm', 'p', '4', '2',
    0, 0, 0, 8, 'f', 'r', 'e', 'e'
};
static const uint64_t mebibyte = 1024 * 1024;

void *blood_mac_nswindow(uint64_t host) {
    assert(NSThread.isMainThread);
    assert(host != 0);
    if (host == 6) return (__bridge void *)first;
    if (host == 7) return (__bridge void *)second;
    return NULL;
}

static NSMutableSet<NSURL *> *created;

static NSURL *Begin(uint64_t host, uint64_t visit, uint64_t size, uint64_t format) {
    assert(codevisor_video_begin(host, visit, size, format) == 1);
    NSURL *directory = videoPane(videoWindow(host), host, visit).file.directory;
    assert(directory && ![created containsObject:directory]);
    [created addObject:directory];
    return directory;
}

static void CheckRemoved(NSURL *directory) {
    assert(![NSFileManager.defaultManager fileExistsAtPath:directory.path]);
}

static void CheckGuards(void) {
    assert(codevisor_video_available() == 1);
    assert(!codevisor_video_begin(0, 1, 1, 1));
    assert(!codevisor_video_begin(8, 1, 1, 1));
    assert(!codevisor_video_begin(6, 0, 1, 1));
    assert(!codevisor_video_begin(6, 1, 0, 1));
    assert(!codevisor_video_begin(6, 1, 500 * mebibyte + 1, 1));
    assert(!codevisor_video_begin(6, 1, UINT64_MAX, 1));
    assert(!codevisor_video_begin(6, 1, 1, 0));
    assert(!codevisor_video_begin(6, 1, 1, 4));
    assert(!codevisor_video_feed(6, 1, 0, emptyMovie, 1));
    assert(!codevisor_video_place(6, 1, rect, 8));
    assert(!codevisor_video_begin(7, 1, 1, 1));
    codevisor_video_stop(0);
    codevisor_video_stop(8);
}

static void *OffMain(void *context) {
    (void)context;
    @autoreleasepool {
        assert(!codevisor_video_available());
        assert(!codevisor_video_begin(6, 1, 1, 1));
        assert(!codevisor_video_feed(6, 1, 0, emptyMovie, 1));
        assert(!codevisor_video_place(6, 1, rect, 8));
        codevisor_video_stop(6);
    }
    return NULL;
}

static void CheckHosts(void) {
    second.contentView = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 320, 240)];
    NSURL *one = Begin(6, 1, 1, 1);
    NSURL *two = Begin(7, 1, 1, 2);
    pthread_t worker;
    assert(pthread_create(&worker, NULL, OffMain, NULL) == 0);
    assert(pthread_join(worker, NULL) == 0);
    assert(codevisor_video_feed(6, 1, 0, emptyMovie, 1) == 1);
    NSURL *replacement = Begin(6, 2, 1, 3);
    CheckRemoved(one);
    assert(!codevisor_video_feed(0, 2, 0, emptyMovie, 1));
    assert(!codevisor_video_feed(6, 0, 0, emptyMovie, 1));
    assert(!codevisor_video_place(0, 2, rect, 8));
    assert(!codevisor_video_place(6, 0, rect, 8));
    assert(!codevisor_video_feed(6, 1, 0, emptyMovie, 1));
    assert(!codevisor_video_place(6, 1, rect, 8));
    assert(codevisor_video_feed(6, 2, 0, emptyMovie, 1) == 1);
    codevisor_video_stop(6);
    codevisor_video_stop(6);
    CheckRemoved(replacement);
    assert(codevisor_video_feed(7, 1, 0, emptyMovie, 1) == 1);
    codevisor_video_stop(7);
    CheckRemoved(two);
}

static void CheckSpool(void) {
    NSArray *names = @[@"video.mp4", @"video.mov", @"video.m4v"];
    NSMutableData *chunk = [NSMutableData dataWithLength:mebibyte];
    ((uint8_t *)chunk.mutableBytes)[mebibyte - 1] = 42;
    for (NSUInteger i = 0; i < names.count; ++i) {
        NSURL *folder = Begin(6, 3, 500 * mebibyte, i + 1);
        NSURL *file = [folder URLByAppendingPathComponent:names[i]];
        struct stat info;
        assert(lstat(folder.fileSystemRepresentation, &info) == 0 && S_ISDIR(info.st_mode));
        assert((info.st_mode & 0777) == 0700);
        assert(lstat(file.fileSystemRepresentation, &info) == 0 && S_ISREG(info.st_mode));
        assert((info.st_mode & 0777) == 0600 && info.st_size == 0);

        assert(codevisor_video_feed(6, 3, 0, emptyMovie, 7) == 1);
        assert(lstat(file.fileSystemRepresentation, &info) == 0 && info.st_size == 7);
        assert(codevisor_video_feed(6, 3, 7, chunk.bytes, mebibyte) == 1);
        NSMutableData *expected = [NSMutableData dataWithBytes:emptyMovie length:7];
        [expected appendData:chunk];
        assert([[NSData dataWithContentsOfURL:file] isEqualToData:expected]);
        codevisor_video_stop(6);
        CheckRemoved(folder);
    }
}

static void CheckBadChunk(uint64_t size, uint64_t offset, const uint8_t *bytes, uint64_t length) {
    NSURL *folder = Begin(6, 4, size, 1);
    assert(codevisor_video_feed(6, 4, 0, emptyMovie, 1) == 1);
    assert(!codevisor_video_feed(6, 4, offset, bytes, length));
    CheckRemoved(folder);
    assert(!codevisor_video_feed(6, 4, 1, emptyMovie, 1));
}

static void CheckChunks(void) {
    CheckBadChunk(2, 1, NULL, 1);
    CheckBadChunk(2, 1, emptyMovie, 0);
    CheckBadChunk(2, 0, emptyMovie, 1);
    CheckBadChunk(3, 2, emptyMovie, 1);
    CheckBadChunk(2, UINT64_MAX, emptyMovie, 1);
    CheckBadChunk(2, 1, emptyMovie, 2);
    CheckBadChunk(1, 1, emptyMovie, 1);
    CheckBadChunk(2, 1, emptyMovie, UINT64_MAX);
    NSData *large = [NSMutableData dataWithLength:mebibyte + 1];
    CheckBadChunk(mebibyte + 2, 1, large.bytes, large.length);
}

static void CheckRejected(const uint8_t *bytes, uint64_t length, const float *geometry, uint64_t count) {
    NSURL *folder = Begin(6, 5, sizeof(emptyMovie), 1);
    assert(codevisor_video_feed(6, 5, 0, bytes, length) == 1);
    assert(!codevisor_video_place(6, 5, geometry, count));
    CheckRemoved(folder);
    assert(!codevisor_video_place(6, 5, rect, 8));
    assert(first.contentView.subviews.count == 0);
}

static void CheckPlacement(void) {
    CheckRejected(emptyMovie, sizeof(emptyMovie), NULL, 8);
    CheckRejected(emptyMovie, sizeof(emptyMovie), rect, 7);
    float invalid[] = {0, 0, 600, 480, 0, 0, 600, NAN};
    CheckRejected(emptyMovie, sizeof(emptyMovie), invalid, 8);
    invalid[7] = -1;
    CheckRejected(emptyMovie, sizeof(emptyMovie), invalid, 8);
    CheckRejected(emptyMovie, sizeof(emptyMovie) - 1, rect, 8);

    NSURL *folder = Begin(6, 5, sizeof(emptyMovie), 1);
    assert(codevisor_video_feed(6, 5, 0, emptyMovie, sizeof(emptyMovie)) == 1);
    NSURL *file = [folder URLByAppendingPathComponent:@"video.mp4"];
    assert(truncate(file.fileSystemRepresentation, sizeof(emptyMovie) + 1) == 0);
    assert(!codevisor_video_place(6, 5, rect, 8));
    CheckRemoved(folder);

    uint8_t malformed[sizeof(emptyMovie)];
    memcpy(malformed, emptyMovie, sizeof(emptyMovie));
    for (NSNumber *size in @[@0, @1, @8, @19, @32]) {
        malformed[3] = size.unsignedCharValue;
        CheckRejected(malformed, sizeof(malformed), rect, 8);
    }
    malformed[3] = 20;
    malformed[4] = 'x';
    CheckRejected(malformed, sizeof(malformed), rect, 8);
}

static NSURL *StartLoading(void) {
    NSURL *folder = Begin(6, 6, sizeof(emptyMovie), 1);
    assert(codevisor_video_feed(6, 6, 0, emptyMovie, 5) == 1);
    assert(codevisor_video_feed(6, 6, 5, emptyMovie + 5, sizeof(emptyMovie) - 5) == 1);
    assert(codevisor_video_place(6, 6, rect, 8) == 1);
    return folder;
}

static void CheckLoading(void) {
    NSURL *cancelled = StartLoading();
    assert(codevisor_video_place(6, 6, rect, 8) == 1);
    codevisor_video_stop(6);
    CheckRemoved(cancelled);
    NSURL *late = StartLoading();
    assert(!codevisor_video_feed(6, 6, sizeof(emptyMovie), emptyMovie, 1));
    CheckRemoved(late);
    NSURL *corrupt = StartLoading();
    NSDate *limit = [NSDate dateWithTimeIntervalSinceNow:10];
    uint64_t status = 1;
    while (status == 1 && limit.timeIntervalSinceNow > 0) {
        @autoreleasepool {
            [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
            status = codevisor_video_place(6, 6, rect, 8);
        }
    }
    assert(status == 0);
    CheckRemoved(corrupt);
    assert(first.contentView.subviews.count == 0);
}

static void CheckOwnership(void) {
    NSURL *folder = Begin(6, 7, 1, 1);
    NSURL *file = [folder URLByAppendingPathComponent:@"video.mp4"];
    NSURL *other = [folder URLByAppendingPathComponent:@"unrelated"];
    NSData *marker = [NSData dataWithBytes:emptyMovie length:1];
    assert([marker writeToURL:other options:NSDataWritingWithoutOverwriting error:NULL]);
    codevisor_video_stop(6);
    CheckRemoved(file);
    assert([[NSData dataWithContentsOfURL:other] isEqualToData:marker]);
    assert(unlink(other.fileSystemRepresentation) == 0);
    assert(rmdir(folder.fileSystemRepresentation) == 0);

    folder = Begin(6, 8, 1, 1);
    file = [folder URLByAppendingPathComponent:@"video.mp4"];
    assert(unlink(file.fileSystemRepresentation) == 0);
    assert([marker writeToURL:file options:NSDataWritingWithoutOverwriting error:NULL]);
    codevisor_video_stop(6);
    assert([[NSData dataWithContentsOfURL:file] isEqualToData:marker]);
    assert(unlink(file.fileSystemRepresentation) == 0);
    assert(rmdir(folder.fileSystemRepresentation) == 0);
}

int main(void) {
    @autoreleasepool {
        first = [VideoTestWindow new];
        first.contentView = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 600, 480)];
        second = [VideoTestWindow new];
        created = [NSMutableSet set];
        CheckGuards();
        CheckHosts();
        CheckSpool();
        CheckChunks();
        CheckPlacement();
        CheckLoading();
        CheckOwnership();
        for (NSURL *directory in created) CheckRemoved(directory);
    }
    return 0;
}
