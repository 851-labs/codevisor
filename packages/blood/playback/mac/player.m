#import <AVFoundation/AVFoundation.h>
#import <QuartzCore/QuartzCore.h>
#include <os/lock.h>
#include <stdbool.h>
#include <stdint.h>

static const int64_t LOADING_LOOK_MS = 4;
typedef struct {
    CMTime time;
    double duration, width, height;
    AVPlayerItemStatus status;
} VideoState;

@interface CVPlayback : NSObject {
@public
    dispatch_queue_t queue;
    AVPlayer *player;
    AVPlayerItem *item;
    bool is_closed;
    os_unfair_lock lock;
    AVPlayerItemVideoOutput *output;
    VideoState state;
    CMTime wanted;
    enum { Idle, Pending, Seeking, Queued } seek;
    bool is_looking;
}
@end

static double seconds_of(CMTime t) { return CMTIME_IS_NUMERIC(t) ? CMTimeGetSeconds(t) : 0; }

@implementation CVPlayback
- (void)look {
    if (!item || is_closed) return;
    CGSize size = item.presentationSize;
    AVPlayerItemStatus status = item.status;
    VideoState now = {
        .time = player.currentTime, .duration = seconds_of(item.duration), .width = size.width,
        .height = size.height, .status = status,
    };
    os_unfair_lock_lock(&lock);
    state = now;
    os_unfair_lock_unlock(&lock);
}
- (void)lookWhileLoading {
    [self look];
    if (is_closed || item.status != AVPlayerItemStatusUnknown) return;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, LOADING_LOOK_MS * (int64_t)NSEC_PER_MSEC), queue, ^{
        [self lookWhileLoading];
    });
}
- (void)seekNext {
    if (!item || is_closed) return;
    os_unfair_lock_lock(&lock);
    bool goes = seek == Pending;
    CMTime to = wanted;
    if (goes) seek = Seeking;
    os_unfair_lock_unlock(&lock);
    if (!goes) return;
    __weak CVPlayback *weak = self;
    dispatch_queue_t own = queue;
    [player seekToTime:to toleranceBefore:kCMTimeZero toleranceAfter:kCMTimeZero completionHandler:^(BOOL finished) {
        (void)finished;
        dispatch_async(own, ^{
            CVPlayback *v = weak;
            if (!v) return;
            [v look];
            os_unfair_lock_lock(&v->lock);
            v->seek = v->seek == Queued ? Pending : Idle;
            os_unfair_lock_unlock(&v->lock);
            [v seekNext];
        });
    }];
}
- (void)makePlayer {
    player = [AVPlayer new];
    player.actionAtItemEnd = AVPlayerActionAtItemEndPause;
    AVPlayerItemVideoOutput *frames = [[AVPlayerItemVideoOutput alloc] initWithOutputSettings:@{
        (id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA),
        (id)kCVPixelBufferMetalCompatibilityKey: @YES,
        (id)kCVPixelBufferIOSurfacePropertiesKey: @{},
        AVVideoColorPropertiesKey: @{
            AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
            AVVideoTransferFunctionKey: AVVideoTransferFunction_IEC_sRGB,
            AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
        },
    }];
    os_unfair_lock_lock(&lock);
    output = frames;
    os_unfair_lock_unlock(&lock);
}
- (void)attach:(NSURL *)url {
    if (is_closed) return;
    if (!url) {
        os_unfair_lock_lock(&lock);
        state.status = AVPlayerItemStatusFailed;
        os_unfair_lock_unlock(&lock);
        return;
    }
    item = [AVPlayerItem playerItemWithURL:url];
    [item addOutput:output];
    [player replaceCurrentItemWithPlayerItem:item];
    [self seekNext];
    [self lookWhileLoading];
}
@end

static CVPlayback *cv_movie_at(uint64_t handle) { return (__bridge CVPlayback *)(void *)(uintptr_t)handle; }
uint64_t cv_movie_open(const uint8_t *path, uint64_t len) {
    @autoreleasepool {
        NSString *name = [[NSString alloc] initWithBytes:path length:len encoding:NSUTF8StringEncoding];
        if (name.length == 0 || memchr(path, 0, len)) return 0;
        CVPlayback *v = [CVPlayback new];
        v->lock = OS_UNFAIR_LOCK_INIT;
        v->queue = dispatch_queue_create("codevisor.playback", dispatch_queue_attr_make_with_qos_class(
            DISPATCH_QUEUE_SERIAL_WITH_AUTORELEASE_POOL, QOS_CLASS_USER_INITIATED, 0));
        dispatch_async(v->queue, ^{ [v makePlayer]; });
        NSURL *url = [name hasPrefix:@"http://127.0.0.1:"] ? [NSURL URLWithString:name] : [NSURL fileURLWithPath:name];
        dispatch_async(v->queue, ^{ [v attach:url]; });
        return (uint64_t)(uintptr_t)CFBridgingRetain(v);
    }
}

void cv_movie_close(uint64_t handle) {
    if (handle == 0) return;
    @autoreleasepool {
        CVPlayback *v = CFBridgingRelease((void *)(uintptr_t)handle);
        dispatch_async(v->queue, ^{
            v->is_closed = true;
            [v->player pause];
            [v->player replaceCurrentItemWithPlayerItem:nil];
        });
    }
}

void cv_movie_play(uint64_t handle, bool plays) {
    @autoreleasepool {
        CVPlayback *v = cv_movie_at(handle);
        dispatch_async(v->queue, ^{
            if (plays) [v->player play]; else [v->player pause];
            [v look];
        });
    }
}

void cv_movie_mute(uint64_t handle, bool is_muted) {
    @autoreleasepool {
        CVPlayback *v = cv_movie_at(handle);
        dispatch_async(v->queue, ^{ v->player.muted = is_muted; });
    }
}

void cv_movie_seek(uint64_t handle, double seconds) {
    @autoreleasepool {
        CVPlayback *v = cv_movie_at(handle);
        os_unfair_lock_lock(&v->lock);
        v->wanted = CMTimeMakeWithSeconds(seconds, 90000);
        v->seek = (v->seek == Seeking || v->seek == Queued) ? Queued : Pending;
        os_unfair_lock_unlock(&v->lock);
        dispatch_async(v->queue, ^{ [v seekNext]; });
    }
}
bool cv_movie_step(uint64_t handle, bool forward) {
    @autoreleasepool {
        CVPlayback *v = cv_movie_at(handle);
        dispatch_async(v->queue, ^{
            if (v->is_closed) return;
            [v->item stepByCount:forward ? 1 : -1];
            [v look];
        });
        return true;
    }
}
uint64_t cv_movie_status(uint64_t handle, double *out, uint64_t room) {
    @autoreleasepool {
        CVPlayback *v = cv_movie_at(handle);
        if (room < 4) return 2;
        os_unfair_lock_lock(&v->lock);
        VideoState now = v->state;
        bool is_moving = v->seek != Idle, looks = !v->is_looking;
        double seconds = seconds_of(is_moving ? v->wanted : now.time);
        v->is_looking = true;
        os_unfair_lock_unlock(&v->lock);
        if (looks) dispatch_async(v->queue, ^{
            os_unfair_lock_lock(&v->lock);
            v->is_looking = false;
            os_unfair_lock_unlock(&v->lock);
            [v look];
        });
        out[0] = seconds;
        out[1] = now.duration;
        out[2] = now.width;
        out[3] = now.height;
        if (now.status == AVPlayerItemStatusFailed) return 2;
        return (now.status == AVPlayerItemStatusReadyToPlay ? 1 : 0) + (is_moving ? 4 : 0);
    }
}
uint64_t cv_movie_take_frame(uint64_t handle) {
    @autoreleasepool {
        CVPlayback *v = cv_movie_at(handle);
        os_unfair_lock_lock(&v->lock);
        AVPlayerItemVideoOutput *output = v->output;
        CMTime seen = v->state.time;
        os_unfair_lock_unlock(&v->lock);
        if (!output) return 0;
        CMTime now = [output itemTimeForHostTime:CACurrentMediaTime()];
        if (!CMTIME_IS_NUMERIC(now)) now = seen;
        if (![output hasNewPixelBufferForItemTime:now]) return 0;
        return (uint64_t)(uintptr_t)[output copyPixelBufferForItemTime:now itemTimeForDisplay:NULL];
    }
}
void cv_movie_release_frame(uint64_t frame) { CVPixelBufferRelease((CVPixelBufferRef)(uintptr_t)frame); }
uint64_t cv_movie_size(uint64_t frame) {
    CVPixelBufferRef buffer = (CVPixelBufferRef)(uintptr_t)frame;
    return (CVPixelBufferGetWidth(buffer) << 32) | CVPixelBufferGetHeight(buffer);
}
uint64_t cv_movie_pixels(uint64_t frame, uint8_t *out, uint64_t count) {
    CVPixelBufferRef buffer = (CVPixelBufferRef)(uintptr_t)frame;
    size_t width = CVPixelBufferGetWidth(buffer) * 4, height = CVPixelBufferGetHeight(buffer);
    if (count != width * height || CVPixelBufferLockBaseAddress(buffer, kCVPixelBufferLock_ReadOnly)) return 0;
    const uint8_t *in = CVPixelBufferGetBaseAddress(buffer);
    size_t row = CVPixelBufferGetBytesPerRow(buffer);
    if (in && row >= width)
        for (size_t i = 0; i < height; ++i) memcpy(out + i * width, in + i * row, width);
    CVPixelBufferUnlockBaseAddress(buffer, kCVPixelBufferLock_ReadOnly);
    return in && row >= width;
}
