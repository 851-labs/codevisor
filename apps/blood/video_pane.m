#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#import <AVKit/AVKit.h>
#import <objc/runtime.h>
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

extern void *blood_mac_nswindow(uint64_t host);

static char videoKey;
static const uint64_t chunkLimit = 1024 * 1024;
static const uint64_t videoLimit = 500 * 1024 * 1024;
static const NSTimeInterval preparationLimit = 30;

static NSString *videoName(uint64_t format) {
    switch (format) {
        case 1: return @"video.mp4";
        case 2: return @"video.mov";
        case 3: return @"video.m4v";
        default: return nil;
    }
}

static BOOL matchesEntry(int descriptor, int directory, const char *name) {
    struct stat opened, current;
    return descriptor >= 0 && fstat(descriptor, &opened) == 0 &&
        fstatat(directory, name, &current, AT_SYMLINK_NOFOLLOW) == 0 &&
        opened.st_dev == current.st_dev && opened.st_ino == current.st_ino;
}

static BOOL hasFileType(int descriptor, uint64_t size) {
    uint32_t header[4];
    if (size < sizeof(header)) return NO;
    ssize_t count;
    do {
        count = pread(descriptor, header, sizeof(header), 0);
    } while (count < 0 && errno == EINTR);
    if (count != (ssize_t)sizeof(header) || memcmp(&header[1], "ftyp", 4)) return NO;

    uint64_t length = ntohl(header[0]);
    uint64_t minimum = 16;
    if (length == 1) {
        length = ((uint64_t)ntohl(header[2]) << 32) | ntohl(header[3]);
        minimum = 24;
    }
    return length >= minimum && length % 4 == 0 && length <= size - 8;
}

@interface CodevisorVideoFile : NSObject
@property(nonatomic, readonly) NSURL *directory;
- (instancetype)initWithName:(NSString *)name size:(uint64_t)size;
- (BOOL)append:(const uint8_t *)bytes length:(uint64_t)length offset:(uint64_t)offset;
- (AVURLAsset *)asset;
- (void)discard;
@end

@implementation CodevisorVideoFile {
    NSURL *_directory;
    NSURL *_url;
    int _folder;
    int _file;
    uint64_t _size;
    uint64_t _written;
}

- (instancetype)initWithName:(NSString *)name size:(uint64_t)size {
    if (!(self = [super init])) return nil;
    _folder = -1;
    _file = -1;
    _size = size;
    NSString *leaf = [NSString stringWithFormat:@"codevisor-video-%d-%@", getpid(), NSUUID.UUID.UUIDString];
    _directory = [NSFileManager.defaultManager.temporaryDirectory URLByAppendingPathComponent:leaf isDirectory:YES];
    if (!_directory || mkdir(_directory.fileSystemRepresentation, 0700) != 0) return nil;
    _folder = open(_directory.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (_folder < 0) {
        rmdir(_directory.fileSystemRepresentation);
        return nil;
    }
    _url = [_directory URLByAppendingPathComponent:name isDirectory:NO];
    _file = openat(_folder, name.fileSystemRepresentation, O_CREAT | O_EXCL | O_RDWR | O_NOFOLLOW | O_CLOEXEC, 0600);
    if (_file < 0) return nil;
    return self;
}

- (BOOL)append:(const uint8_t *)bytes length:(uint64_t)length offset:(uint64_t)offset {
    if (!bytes || !length || length > chunkLimit || offset != _written || length > _size - _written) return NO;
    while (length) {
        ssize_t count = write(_file, bytes, length);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) return NO;
        bytes += count;
        _written += count;
        length -= count;
    }
    return YES;
}

- (AVURLAsset *)asset {
    struct stat info;
    if (_written != _size || fstat(_file, &info) != 0 || info.st_size != (off_t)_size) return nil;
    if (!matchesEntry(_folder, AT_FDCWD, _directory.fileSystemRepresentation) ||
        !matchesEntry(_file, AT_FDCWD, _url.fileSystemRepresentation) || !hasFileType(_file, _size)) return nil;
    NSString *type = [_url.pathExtension isEqual:@"mov"] ? @"video/quicktime" : @"video/mp4";
    return [AVURLAsset URLAssetWithURL:_url options:@{
        AVURLAssetOverrideMIMETypeKey: type,
        AVURLAssetReferenceRestrictionsKey: @(AVAssetReferenceRestrictionForbidAll),
        AVURLAssetShouldSupportAliasDataReferencesKey: @NO
    }];
}

- (void)discard {
    if (_file >= 0) {
        NSString *name = _url.lastPathComponent;
        if (matchesEntry(_file, _folder, name.fileSystemRepresentation))
            unlinkat(_folder, name.fileSystemRepresentation, 0);
        close(_file);
        _file = -1;
    }
    if (_folder >= 0) {
        if (matchesEntry(_folder, AT_FDCWD, _directory.fileSystemRepresentation))
            rmdir(_directory.fileSystemRepresentation);
        close(_folder);
        _folder = -1;
    }
}

- (void)dealloc { [self discard]; }

@end

static BOOL validGeometry(const float *geometry, uint64_t count) {
    if (!geometry || count != 8) return NO;
    for (int i = 0; i < 8; ++i) if (!isfinite(geometry[i])) return NO;
    return geometry[2] >= 0 && geometry[3] >= 0 && geometry[6] >= 0 && geometry[7] >= 0;
}

static NSRect videoRect(NSView *content, const float *p) {
    CGFloat y = content.isFlipped ? NSMinY(content.bounds) + p[1] : NSMaxY(content.bounds) - p[1] - p[3];
    return NSMakeRect(NSMinX(content.bounds) + p[0], y, p[2], p[3]);
}

static BOOL playableVideo(AVAsset *asset, NSArray<NSString *> *keys) {
    for (NSString *key in keys)
        if ([asset statusOfValueForKey:key error:NULL] != AVKeyValueStatusLoaded) return NO;
    if (!asset.playable || asset.hasProtectedContent) return NO;
    CMTime duration = asset.duration;
    if (!CMTIME_IS_NUMERIC(duration) || duration.value <= 0) return NO;
    for (AVAssetTrack *track in asset.tracks)
        if ([track.mediaType isEqual:AVMediaTypeVideo]) return YES;
    return NO;
}

static BOOL hasEnabledVideo(AVPlayerItem *item) {
    for (AVPlayerItemTrack *track in item.tracks)
        if (track.enabled && [track.assetTrack.mediaType isEqual:AVMediaTypeVideo]) return YES;
    return NO;
}

typedef NS_ENUM(NSUInteger, VideoPhase) {
    VideoReceiving, VideoLoading, VideoWaiting, VideoPrepared, VideoStarted, VideoStopped
};

@interface CodevisorVideoPane : NSObject
@property(nonatomic, readonly) CodevisorVideoFile *file;
@property(nonatomic, readonly) uint64_t host;
@property(nonatomic, readonly) uint64_t visit;
- (instancetype)initWithHost:(uint64_t)host visit:(uint64_t)visit file:(CodevisorVideoFile *)file;
- (BOOL)feed:(const uint8_t *)bytes length:(uint64_t)length offset:(uint64_t)offset;
- (uint64_t)place:(NSView *)content geometry:(const float *)geometry count:(uint64_t)count;
- (void)stop;
@end

@implementation CodevisorVideoPane {
    CodevisorVideoFile *_file;
    VideoPhase _phase;
    NSTimeInterval _deadline;
    AVURLAsset *_asset;
    AVPlayer *_player;
    AVPlayerView *_view;
    id _failureObserver;
    __weak NSResponder *_previous;
}

- (instancetype)initWithHost:(uint64_t)host visit:(uint64_t)visit file:(CodevisorVideoFile *)file {
    if (!(self = [super init])) return nil;
    _host = host;
    _visit = visit;
    _file = file;
    _phase = VideoReceiving;
    return self;
}

- (BOOL)feed:(const uint8_t *)bytes length:(uint64_t)length offset:(uint64_t)offset {
    if (_phase == VideoReceiving && [_file append:bytes length:length offset:offset]) return YES;
    [self stop];
    return NO;
}

- (void)preparePlayer {
    AVPlayerItem *item = [AVPlayerItem playerItemWithAsset:_asset];
    _player = [AVPlayer new];
    _player.allowsExternalPlayback = NO;
    if (!item || !_player) { [self stop]; return; }

    __weak CodevisorVideoPane *weak = self;
    _failureObserver = [NSNotificationCenter.defaultCenter
        addObserverForName:AVPlayerItemFailedToPlayToEndTimeNotification object:item
        queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
            (void)note;
            [weak stop];
        }];
    _phase = VideoWaiting;
    [_player replaceCurrentItemWithPlayerItem:item];
}

- (void)load {
    _asset = [_file asset];
    if (!_asset) { [self stop]; return; }
    _phase = VideoLoading;
    _deadline = NSProcessInfo.processInfo.systemUptime + preparationLimit;
    NSArray *keys = @[@"playable", @"tracks", @"duration", @"hasProtectedContent"];
    __weak CodevisorVideoPane *weak = self;
    [_asset loadValuesAsynchronouslyForKeys:keys completionHandler:^{
        dispatch_async(dispatch_get_main_queue(), ^{
            CodevisorVideoPane *pane = weak;
            if (!pane || pane->_phase != VideoLoading) return;
            if (!playableVideo(pane->_asset, keys)) { [pane stop]; return; }
            [pane preparePlayer];
        });
    }];
}

- (void)show:(NSRect)clip inView:(NSView *)content {
    if (!_view) {
        _previous = content.window.firstResponder;
        _view = [[AVPlayerView alloc] initWithFrame:clip];
        if (!_view) { [self stop]; return; }
        _view.controlsStyle = AVPlayerViewControlsStyleFloating;
        _view.videoGravity = AVLayerVideoGravityResizeAspect;
        _view.clipsToBounds = YES;
        _view.allowsPictureInPicturePlayback = NO;
        _view.showsSharingServiceButton = NO;
        _view.showsFullScreenToggleButton = NO;
        _view.player = _player;
    }
    if (_view.superview != content) [content addSubview:_view];
    if (!NSEqualRects(_view.frame, clip)) _view.frame = clip;
    if (_view.hidden) _view.hidden = NO;
    if (_phase == VideoPrepared) {
        _phase = VideoStarted;
        [_player play];
    }
}

- (void)hide {
    if (!_view || _view.hidden) return;
    NSResponder *focus = _view.window.firstResponder;
    if ([focus isKindOfClass:NSView.class] && [(NSView *)focus isDescendantOf:_view])
        [_view.window makeFirstResponder:_previous];
    _view.hidden = YES;
}

- (uint64_t)place:(NSView *)content geometry:(const float *)geometry count:(uint64_t)count {
    if (!content || !validGeometry(geometry, count)) { [self stop]; return 0; }
    if (_phase == VideoReceiving) [self load];
    if (_phase == VideoStopped) return 0;
    if ((_phase == VideoLoading || _phase == VideoWaiting) && NSProcessInfo.processInfo.systemUptime >= _deadline) {
        [self stop];
        return 0;
    }
    if (_phase == VideoLoading) return 1;

    AVPlayerItem *item = _player.currentItem;
    if (!item || item.status == AVPlayerItemStatusFailed || _player.status == AVPlayerStatusFailed) {
        [self stop];
        return 0;
    }
    if (item.status != AVPlayerItemStatusReadyToPlay || _player.status != AVPlayerStatusReadyToPlay) return 1;
    if (_phase == VideoWaiting) {
        if (!hasEnabledVideo(item)) { [self stop]; return 0; }
        _phase = VideoPrepared;
    }

    NSRect frame = videoRect(content, geometry);
    NSRect clip = NSIntersectionRect(content.bounds, NSIntersectionRect(frame, videoRect(content, geometry + 4)));
    if (NSIsEmptyRect(clip)) {
        [self hide];
        return 2;
    }
    [self show:clip inView:content];
    return _phase == VideoStarted ? 2 : 0;
}

- (void)stop {
    if (_phase == VideoStopped) return;
    _phase = VideoStopped;
    if (_failureObserver) [NSNotificationCenter.defaultCenter removeObserver:_failureObserver];
    _failureObserver = nil;
    [_player pause];
    [self hide];
    _view.player = nil;
    [_view removeFromSuperview];
    _view = nil;
    [_player replaceCurrentItemWithPlayerItem:nil];
    _player = nil;
    [_asset cancelLoading];
    _asset = nil;
    [_file discard];
    _file = nil;
}

- (void)dealloc { [self stop]; }

@end

static NSWindow *videoWindow(uint64_t host) {
    if (!host || !NSThread.isMainThread) return nil;
    return (__bridge NSWindow *)blood_mac_nswindow(host);
}

static CodevisorVideoPane *videoPane(NSWindow *window, uint64_t host, uint64_t visit) {
    if (!window) return nil;
    CodevisorVideoPane *pane = objc_getAssociatedObject(window, &videoKey);
    if (pane.host != host || pane.visit != visit) return nil;
    return pane;
}

uint64_t codevisor_video_available(void) {
    return NSThread.isMainThread;
}

void codevisor_video_stop(uint64_t host) {
    NSWindow *window = videoWindow(host);
    if (!window) return;
    CodevisorVideoPane *pane = objc_getAssociatedObject(window, &videoKey);
    if (pane.host != host) return;
    [pane stop];
    objc_setAssociatedObject(window, &videoKey, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

uint64_t codevisor_video_begin(uint64_t host, uint64_t visit, uint64_t size, uint64_t format) {
    NSString *name = videoName(format);
    if (!visit || !size || size > videoLimit || !name) return 0;
    NSWindow *window = videoWindow(host);
    if (!window.contentView) return 0;
    CodevisorVideoPane *previous = objc_getAssociatedObject(window, &videoKey);
    [previous stop];
    CodevisorVideoFile *file = [[CodevisorVideoFile alloc] initWithName:name size:size];
    if (!file) return 0;
    CodevisorVideoPane *pane = [[CodevisorVideoPane alloc] initWithHost:host visit:visit file:file];
    objc_setAssociatedObject(window, &videoKey, pane, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    return pane != nil;
}

uint64_t codevisor_video_feed(uint64_t host, uint64_t visit, uint64_t offset, const uint8_t *bytes, uint64_t length) {
    if (!visit) return 0;
    CodevisorVideoPane *pane = videoPane(videoWindow(host), host, visit);
    return [pane feed:bytes length:length offset:offset];
}

uint64_t codevisor_video_place(uint64_t host, uint64_t visit, const float *geometry, uint64_t count) {
    if (!visit) return 0;
    NSWindow *window = videoWindow(host);
    CodevisorVideoPane *pane = videoPane(window, host, visit);
    if (!pane) return 0;
    return [pane place:window.contentView geometry:geometry count:count];
}
