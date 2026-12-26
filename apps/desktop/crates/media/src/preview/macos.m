#import <AVFoundation/AVFoundation.h>
#import <AVKit/AVKit.h>
#import <PDFKit/PDFKit.h>
#import <Quartz/Quartz.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <fcntl.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <unistd.h>

typedef struct {
    int64_t value;
    int32_t scale;
} CVInspectorTime;

typedef uint8_t *(*CVInspectorAllocate)(void *output, uint32_t width, uint32_t height);

static const CMTime zeroTime = {0, 1, kCMTimeFlags_Valid, 0};

static bool localFile(int fd, struct stat *info) {
    struct statfs volume;
    return fd >= 0 && fstat(fd, info) == 0 && S_ISREG(info->st_mode) &&
           info->st_nlink == 1 && !(info->st_flags & SF_DATALESS) &&
           fstatfs(fd, &volume) == 0 && (volume.f_flags & MNT_LOCAL);
}

static bool sameFile(int fd, const struct stat *expected) {
    struct stat actual;
    return localFile(fd, &actual) && actual.st_dev == expected->st_dev &&
           actual.st_ino == expected->st_ino && actual.st_size == expected->st_size;
}

int cv_inspector_open_local(const char *path) {
    if (!path || path[0] != '/' || path[1] == '/') return -1;
    int flags = O_CLOEXEC | O_NOFOLLOW_ANY | O_NONBLOCK;
    int probe = open(path, flags | O_EVTONLY);
    if (probe < 0) return -1;
    struct stat info;
    int fd = localFile(probe, &info) ? open(path, flags | O_RDONLY) : -1;
    close(probe);
    if (fd < 0 || sameFile(fd, &info)) return fd;
    close(fd);
    return -1;
}

bool cv_inspector_has_preview(const char *extension) {
    @autoreleasepool {
        if (@available(macOS 11.0, *)) {
            UTType *type = [UTType typeWithFilenameExtension:[NSString stringWithUTF8String:extension]];
            return type && !type.dynamic && ![type isEqual:UTTypeData] &&
                   ![type conformsToType:UTTypeArchive] && ![type conformsToType:UTTypeExecutable] &&
                   ![type conformsToType:UTTypeDiskImage] && ![type conformsToType:UTTypeDatabase];
        }
        return false;
    }
}

@interface CVInspectorPDFDelegate : NSObject <PDFViewDelegate>
@end

@implementation CVInspectorPDFDelegate
- (void)PDFViewWillClickOnLink:(PDFView *)sender withURL:(NSURL *)url {}

- (void)PDFViewOpenPDF:(PDFView *)sender forRemoteGoToAction:(PDFActionRemoteGoTo *)action {}
@end

@interface CVInspectorPDFView : PDFView
@property(nonatomic, strong) CVInspectorPDFDelegate *navigationDelegate;
- (void)fitCurrentPage;
@end

@implementation CVInspectorPDFView {
    NSSize _fittedSize;
    CGFloat _fittedScale;
}

- (void)performAction:(PDFAction *)action {
    if (![action isKindOfClass:PDFActionGoTo.class]) return;
    PDFDestination *destination = ((PDFActionGoTo *)action).destination;
    if (destination.page.document == self.document) [self goToDestination:destination];
}

- (void)fitCurrentPage {
    _fittedSize = NSZeroSize;
    _fittedScale = 0;
    self.needsLayout = YES;
}

- (void)layout {
    [super layout];
    NSSize bounds = self.bounds.size;
    if (NSEqualSizes(bounds, _fittedSize) || bounds.width <= 0 || bounds.height <= 0) return;
    if (_fittedScale && self.scaleFactor != _fittedScale) return;

    if (!self.document.pageCount) return;
    PDFPage *first = [self.document pageAtIndex:0];
    PDFPage *page = self.currentPage ?: first;
    if (!page) return;
    NSSize size = [page boundsForBox:self.displayBox].size;
    if (!isfinite(size.width) || !isfinite(size.height) || size.width <= 0 || size.height <= 0) return;

    BOOL rotated = page.rotation % 180 != 0;
    NSEdgeInsets margin = self.pageBreakMargins;
    CGFloat width = (rotated ? size.height : size.width) + margin.left + margin.right;
    CGFloat height = (rotated ? size.width : size.height) + margin.top + margin.bottom;
    CGFloat fit = MIN(bounds.width / width, bounds.height / height);
    _fittedSize = bounds;
    self.minScaleFactor = fit / 4;
    self.maxScaleFactor = MAX(8, fit * 2);
    self.scaleFactor = fit;
    _fittedScale = self.scaleFactor;
    if (page == first) {
        [self.documentView scrollPoint:NSZeroPoint];
    } else {
        [self goToPage:page];
    }
}
@end

@interface CVInspectorPlayerView : AVPlayerView
- (void)cvObserveReadiness:(dispatch_block_t)notify;
- (void)cvStopObserving;
@end

static char statusContext;

@implementation CVInspectorPlayerView {
    AVPlayerItem *_observed;
    dispatch_block_t _notify;
}

- (void)cvObserveReadiness:(dispatch_block_t)notify {
    _notify = [notify copy];
    _observed = self.player.currentItem;
    [_observed addObserver:self forKeyPath:@"status" options:NSKeyValueObservingOptionInitial context:&statusContext];
}

- (void)observeValueForKeyPath:(NSString *)keyPath ofObject:(id)object
                        change:(NSDictionary<NSKeyValueChangeKey, id> *)change context:(void *)context {
    if (context != &statusContext) {
        [super observeValueForKeyPath:keyPath ofObject:object change:change context:context];
        return;
    }
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self->_observed.status != AVPlayerItemStatusUnknown) [self cvStopObserving];
    });
}

- (void)cvStopObserving {
    [_observed removeObserver:self forKeyPath:@"status" context:&statusContext];
    _observed = nil;
    dispatch_block_t notify = _notify;
    _notify = nil;
    if (notify) notify();
}

- (void)viewDidHide {
    [super viewDidHide];
    [self.player pause];
}
@end

static NSURL *fileURL(const char *path) {
    return [NSURL fileURLWithFileSystemRepresentation:path isDirectory:NO relativeToURL:nil];
}

void *cv_inspector_pdf_data(int fd, uint64_t length) {
    @autoreleasepool {
        char signature[5];
        if (length < sizeof(signature) || pread(fd, signature, sizeof(signature), 0) != sizeof(signature) ||
            memcmp(signature, "%PDF-", sizeof(signature)) != 0) return NULL;
        void *bytes = malloc(length);
        if (!bytes) return NULL;
        if (pread(fd, bytes, length, 0) != (ssize_t)length) {
            free(bytes);
            return NULL;
        }
        NSData *data = [NSData dataWithBytesNoCopy:bytes length:length freeWhenDone:YES];
        return (__bridge_retained void *)data;
    }
}

static PDFDocument *pdfDocument(void *data) {
    return [[PDFDocument alloc] initWithData:(__bridge NSData *)data];
}

void *cv_inspector_pdf_read(void *data) {
    @autoreleasepool {
        @try {
            PDFDocument *document = pdfDocument(data);
            if (!document.isLocked && !document.pageCount) return NULL;
            return (__bridge_retained void *)document;
        } @catch (NSException *exception) {
            return NULL;
        }
    }
}

void cv_inspector_release(void *object) {
    @autoreleasepool {
        CFBridgingRelease(object);
    }
}

void *cv_inspector_pdf_view(void *document) {
    CVInspectorPDFView *view = [[CVInspectorPDFView alloc] initWithFrame:NSZeroRect];
    view.navigationDelegate = [[CVInspectorPDFDelegate alloc] init];
    view.delegate = view.navigationDelegate;
    view.displayMode = kPDFDisplaySinglePageContinuous;
    view.displayDirection = kPDFDisplayDirectionVertical;
    view.document = (__bridge PDFDocument *)document;
    return (__bridge_retained void *)view;
}

bool cv_inspector_pdf_unlocked(void *handle) {
    PDFView *view = (__bridge PDFView *)handle;
    return view.document && !view.document.isLocked;
}

bool cv_inspector_pdf_key(void *handle, uint8_t key) {
    CVInspectorPDFView *view = (__bridge CVInspectorPDFView *)handle;
    if (!view.window || view.hiddenOrHasHiddenAncestor || !cv_inspector_pdf_unlocked(handle)) return false;
    switch (key) {
        case 'F': [view goToFirstPage:nil]; break;
        case 'L': [view goToLastPage:nil]; break;
        case 'P': [view goToPreviousPage:nil]; break;
        case 'N': [view goToNextPage:nil]; break;
        case 'U': [view.documentView.enclosingScrollView scrollLineUp:nil]; break;
        case 'D': [view.documentView.enclosingScrollView scrollLineDown:nil]; break;
        case '+': [view zoomIn:nil]; break;
        case '-': [view zoomOut:nil]; break;
        case '0': [view fitCurrentPage]; break;
        default: return false;
    }
    return true;
}

size_t cv_inspector_visible_pages(void *handle, uint32_t *indices, size_t capacity) {
    PDFView *view = (__bridge PDFView *)handle;
    if (!capacity || !cv_inspector_pdf_unlocked(handle)) return 0;
    PDFDocument *document = view.document;
    NSArray<PDFPage *> *pages = view.visiblePages;
    if (!pages.count && view.currentPage) pages = @[view.currentPage];
    size_t count = 0;
    for (PDFPage *page in pages) {
        NSUInteger index = [document indexForPage:page];
        if (index < document.pageCount && index < UINT32_MAX) indices[count++] = (uint32_t)index;
        if (count == capacity) break;
    }
    return count;
}

static CGContextRef bitmap(void *output, CVInspectorAllocate allocate, uint32_t width, uint32_t height) {
    uint8_t *pixels = allocate(output, width, height);
    if (!pixels) return NULL;
    CGColorSpaceRef color = CGColorSpaceCreateDeviceRGB();
    CGContextRef context = CGBitmapContextCreate(pixels, width, height, 8, width * 4, color,
                                                 kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little);
    CGColorSpaceRelease(color);
    if (!context) return NULL;
    CGContextSetRGBFillColor(context, 1, 1, 1, 1);
    CGContextFillRect(context, CGRectMake(0, 0, width, height));
    return context;
}

bool cv_inspector_pdf_page(void *data, uint32_t index, uint32_t edge, void *output, CVInspectorAllocate allocate) {
    @autoreleasepool {
        CGContextRef context = NULL;
        @try {
            PDFDocument *document = pdfDocument(data);
            if (document.isLocked || index >= document.pageCount) return false;
            PDFPage *page = [document pageAtIndex:index];
            if (!page) return false;
            CGRect bounds = CGRectApplyAffineTransform([page boundsForBox:kPDFDisplayBoxCropBox],
                                                       [page transformForBox:kPDFDisplayBoxCropBox]);
            CGSize size = bounds.size;
            if (CGRectIsEmpty(bounds) || !isfinite(size.width) || !isfinite(size.height)) return false;
            CGFloat scale = MIN(3.0, edge / MAX(size.width, size.height));
            uint32_t width = (uint32_t)MIN(edge, ceil(size.width * scale));
            uint32_t height = (uint32_t)MIN(edge, ceil(size.height * scale));
            context = bitmap(output, allocate, width, height);
            if (!context) return false;
            CGContextScaleCTM(context, scale, scale);
            [page drawWithBox:kPDFDisplayBoxCropBox toContext:context];
            return true;
        } @catch (NSException *exception) {
            return false;
        } @finally {
            if (context) CGContextRelease(context);
        }
    }
}

static AVURLAsset *localAsset(NSURL *url) {
    if (!url.isFileURL || url.host.length) return nil;
    NSDictionary *options = @{
        AVURLAssetReferenceRestrictionsKey: @(AVAssetReferenceRestrictionForbidAll),
        AVURLAssetShouldSupportAliasDataReferencesKey: @NO
    };
    AVURLAsset *asset = [AVURLAsset URLAssetWithURL:url options:options];
    return asset.referenceRestrictions == AVAssetReferenceRestrictionForbidAll ? asset : nil;
}

void *cv_inspector_video_read(const char *path, int fd) {
    @autoreleasepool {
        @try {
            struct stat info;
            if (lstat(path, &info) != 0 || !S_ISREG(info.st_mode) || !sameFile(fd, &info)) return NULL;
            AVURLAsset *asset = localAsset(fileURL(path));
            if (!asset) return NULL;
            return (__bridge_retained void *)asset;
        } @catch (NSException *exception) {
            return NULL;
        }
    }
}

static AVAssetTrack *videoTrack(AVURLAsset *asset, dispatch_time_t deadline) {
    if (@available(macOS 12.0, *)) {
        __block AVAssetTrack *track = nil;
        dispatch_semaphore_t ready = dispatch_semaphore_create(0);
        [asset loadTracksWithMediaType:AVMediaTypeVideo completionHandler:^(NSArray<AVAssetTrack *> *tracks, NSError *error) {
            if (!error) track = tracks.firstObject;
            dispatch_semaphore_signal(ready);
        }];
        if (dispatch_semaphore_wait(ready, deadline) || !track) return nil;
        CGSize size = track.naturalSize;
        if (!isfinite(size.width) || !isfinite(size.height) || size.width <= 0 || size.height <= 0 ||
            MAX(size.width, size.height) > 8192 || size.width * size.height > 4096 * 8192) return nil;
        return track;
    }
    return nil;
}

static void *playerView(AVURLAsset *asset) {
    if (!asset) return NULL;
    CVInspectorPlayerView *view = [[CVInspectorPlayerView alloc] initWithFrame:NSZeroRect];
    view.controlsStyle = AVPlayerViewControlsStyleFloating;
    view.player = [AVPlayer playerWithPlayerItem:[AVPlayerItem playerItemWithAsset:asset]];
    return (__bridge_retained void *)view;
}

void *cv_inspector_player(const char *path) {
    return playerView(localAsset(fileURL(path)));
}

void *cv_inspector_video_player(void *asset) {
    return playerView((__bridge AVURLAsset *)asset);
}

void cv_inspector_watch_video(void *handle, void *context, void (*notify)(void *)) {
    CVInspectorPlayerView *view = (__bridge CVInspectorPlayerView *)handle;
    [view cvObserveReadiness:^{ notify(context); }];
}

bool cv_inspector_video_ready(void *handle, void *asset) {
    if (@available(macOS 12.0, *)) {
        AVPlayerItem *item = ((__bridge AVPlayerView *)handle).player.currentItem;
        return item.asset == (__bridge AVURLAsset *)asset && item.status == AVPlayerItemStatusReadyToPlay;
    }
    return false;
}

static bool usableTime(CMTime time) {
    return CMTIME_IS_NUMERIC(time) && time.timescale > 0 && time.epoch == 0;
}

#include "frames.h"

bool cv_inspector_pause(void *handle, void *asset, CVInspectorTime *time, CVInspectorTime *length) {
    if (!cv_inspector_video_ready(handle, asset)) return false;
    AVPlayer *player = ((__bridge AVPlayerView *)handle).player;
    AVPlayerItem *item = player.currentItem;
    [player pause];
    CMTime current = player.currentTime;
    if (!usableTime(current)) return false;
    CMTime duration = item.duration;
    if (usableTime(duration)) *length = (CVInspectorTime){duration.value, duration.timescale};
    *time = (CVInspectorTime){current.value, current.timescale};
    return true;
}

static id generateImage(AVAssetImageGenerator *generator, CMTime time, CMTime *actual, dispatch_time_t deadline) {
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block id frame = nil;
    __block CMTime displayed = zeroTime;
    [generator generateCGImagesAsynchronouslyForTimes:@[[NSValue valueWithCMTime:time]]
                                   completionHandler:^(CMTime requested, CGImageRef image, CMTime result,
                                                       AVAssetImageGeneratorResult status, NSError *error) {
        (void)requested;
        (void)error;
        if (status == AVAssetImageGeneratorSucceeded && image && usableTime(result)) {
            frame = (__bridge id)image;
            displayed = result;
        }
        dispatch_semaphore_signal(done);
    }];
    if (dispatch_semaphore_wait(done, deadline)) {
        [generator cancelAllCGImageGeneration];
        return nil;
    }
    *actual = displayed;
    return frame;
}

bool cv_inspector_frame(void *asset, CVInspectorTime *time, CVInspectorTiming *timing, bool exact, uint32_t edge,
                        void *output, CVInspectorAllocate allocate) {
    @autoreleasepool {
        CGContextRef context = NULL;
        @try {
            if (time->scale <= 0 || time->value < 0) return false;
            AVURLAsset *movie = (__bridge AVURLAsset *)asset;
            dispatch_time_t deadline = dispatch_time(DISPATCH_TIME_NOW, 8 * NSEC_PER_SEC);
            AVAssetTrack *track = videoTrack(movie, deadline);
            if (!track) return false;
            AVAssetImageGenerator *generator = [AVAssetImageGenerator assetImageGeneratorWithAsset:movie];
            generator.appliesPreferredTrackTransform = YES;
            generator.maximumSize = CGSizeMake(edge, edge);
            if (exact) {
                generator.requestedTimeToleranceBefore = zeroTime;
                generator.requestedTimeToleranceAfter = zeroTime;
            }
            CMTime requested = {time->value, time->scale, kCMTimeFlags_Valid, 0};
            CMTime actual = zeroTime;
            __attribute__((objc_precise_lifetime)) id frame = generateImage(generator, requested, &actual, deadline);
            if (!frame && !exact) frame = generateImage(generator, zeroTime, &actual, deadline);
            if (!frame) return false;
            CGImageRef image = (__bridge CGImageRef)frame;
            size_t width = CGImageGetWidth(image);
            size_t height = CGImageGetHeight(image);
            if (!width || !height || width > edge || height > edge) return false;
            context = bitmap(output, allocate, (uint32_t)width, (uint32_t)height);
            if (!context) return false;
            CGContextDrawImage(context, CGRectMake(0, 0, width, height), image);
            if (timing) frameTiming(movie, track, requested, timing);
            *time = (CVInspectorTime){MAX(0, actual.value), actual.timescale};
            return true;
        } @catch (NSException *exception) {
            return false;
        } @finally {
            if (context) CGContextRelease(context);
        }
    }
}

void *cv_inspector_quick_look(const char *path) {
    QLPreviewView *view = [[QLPreviewView alloc] initWithFrame:NSZeroRect style:QLPreviewViewStyleNormal];
    view.shouldCloseWithWindow = NO;
    view.previewItem = fileURL(path);
    return (__bridge_retained void *)view;
}

void cv_inspector_close(void *handle) {
    NSView *view = (__bridge_transfer NSView *)handle;
    if ([view isKindOfClass:QLPreviewView.class]) {
        [(QLPreviewView *)view close];
    } else if ([view isKindOfClass:CVInspectorPlayerView.class]) {
        CVInspectorPlayerView *player = (CVInspectorPlayerView *)view;
        [player cvStopObserving];
        [player.player pause];
        player.player = nil;
    } else if ([view isKindOfClass:PDFView.class]) {
        [(PDFView *)view setDocument:nil];
    }
}
