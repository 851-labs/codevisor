// The film of film.blood on the Mac: H.264 in an MP4, which browsers and GitHub play too. AVFoundation is loaded when
// somebody films, so an app that doesn't starts without it.
#import <AVFoundation/AVFoundation.h>
#import <CoreVideo/CoreVideo.h>
#include <dlfcn.h>

// What dev_tools_film_* say. The numbers of `film.blood`.
enum { FINE = 0, NO_ENCODER = 1, NO_FILE = 2, ENCODER_FAILED = 3 };
enum { BITS_A_PIXEL_AND_SECOND = 8, LONGEST_WAIT_MS = 5000 };

static AVAssetWriter *g_writer;
static AVAssetWriterInput *g_input;
static AVAssetWriterInputPixelBufferAdaptor *g_frames;
static size_t g_wide, g_high;
static int32_t g_rate;

static NSString *named(void *library, const char *name) {
    NSString *const __unsafe_unretained *at = (NSString *const __unsafe_unretained *)dlsym(library, name);
    return at ? *at : nil;
}
static CMTime time_of(uint64_t frame) {
    return (CMTime){ .value = (int64_t)frame, .timescale = g_rate, .flags = kCMTimeFlags_Valid };
}
static void forget(void) {
    g_writer = nil;
    g_input = nil;
    g_frames = nil;
}

// A film of `wide` by `high` pixels, both even, with `rate` frames a second. It takes the place of the file.
uint64_t dev_tools_film_open(const uint8_t *path, uint64_t len, uint64_t wide, uint64_t high, uint64_t rate) {
    @autoreleasepool {
        void *library = dlopen("/System/Library/Frameworks/AVFoundation.framework/AVFoundation", RTLD_LAZY);
        if (!library || g_writer) return NO_ENCODER;
        NSString *file = [[NSString alloc] initWithBytes:path length:(NSUInteger)len encoding:NSUTF8StringEncoding];
        if (!file) return NO_FILE;
        [NSFileManager.defaultManager removeItemAtPath:file error:nil];
        NSString *kind = named(library, "AVFileTypeMPEG4");
        NSString *video = named(library, "AVMediaTypeVideo");
        NSArray<NSString *> *names = @[
            named(library, "AVVideoCodecKey") ?: @"", named(library, "AVVideoWidthKey") ?: @"",
            named(library, "AVVideoHeightKey") ?: @"", named(library, "AVVideoCompressionPropertiesKey") ?: @"",
            named(library, "AVVideoAverageBitRateKey") ?: @"",
        ];
        if (!kind || !video || [names containsObject:@""]) return NO_ENCODER;
        g_writer = [[NSClassFromString(@"AVAssetWriter") alloc] initWithURL:[NSURL fileURLWithPath:file]
                                                                   fileType:kind error:nil];
        if (!g_writer) return NO_FILE;
        g_input = [NSClassFromString(@"AVAssetWriterInput") assetWriterInputWithMediaType:video outputSettings:@{
            names[0]: @"avc1", names[1]: @(wide), names[2]: @(high),
            names[3]: @{ names[4]: @(wide * high * BITS_A_PIXEL_AND_SECOND) },
        }];
        g_frames = [NSClassFromString(@"AVAssetWriterInputPixelBufferAdaptor")
            assetWriterInputPixelBufferAdaptorWithAssetWriterInput:g_input sourcePixelBufferAttributes:@{
                (NSString *)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA),
                (NSString *)kCVPixelBufferWidthKey: @(wide), (NSString *)kCVPixelBufferHeightKey: @(high),
            }];
        g_wide = (size_t)wide;
        g_high = (size_t)high;
        g_rate = (int32_t)rate;
        [g_writer addInput:g_input];
        if (![g_writer startWriting]) { forget(); return NO_FILE; }
        [g_writer startSessionAtSourceTime:time_of(0)];
        return FINE;
    }
}

// The window from frame number `frame` on: `count` pixels as 0xRRGGBB in rows of `wide`. Where a window has become
// smaller than the film, the film is white, and what is larger is cut off.
uint64_t dev_tools_film_add(const uint32_t *pixels, uint64_t count, uint64_t wide, uint64_t frame) {
    @autoreleasepool {
        if (!g_writer || wide == 0) return ENCODER_FAILED;
        for (int i = 0; !g_input.readyForMoreMediaData; i++) {
            if (i == LONGEST_WAIT_MS || g_writer.status != 1 /* AVAssetWriterStatusWriting */) return ENCODER_FAILED;
            usleep(1000);
        }
        CVPixelBufferRef into = NULL;
        if (!g_frames.pixelBufferPool) return ENCODER_FAILED;
        if (CVPixelBufferPoolCreatePixelBuffer(NULL, g_frames.pixelBufferPool, &into) != kCVReturnSuccess) {
            return ENCODER_FAILED;
        }
        CVPixelBufferLockBaseAddress(into, 0);
        uint8_t *base = CVPixelBufferGetBaseAddress(into);
        size_t stride = CVPixelBufferGetBytesPerRow(into);
        size_t across = MIN(g_wide, (size_t)wide), down = MIN(g_high, (size_t)(count / wide));
        for (size_t y = 0; y < g_high; y++) {
            memset(base + y * stride, 0xFF, g_wide * 4);
            if (y < down) memcpy(base + y * stride, pixels + y * wide, across * 4);
        }
        CVPixelBufferUnlockBaseAddress(into, 0);
        BOOL took = [g_frames appendPixelBuffer:into withPresentationTime:time_of(frame)];
        CVPixelBufferRelease(into);
        return took ? FINE : ENCODER_FAILED;
    }
}

// The last frame stays until number `end`. Then the file is whole.
uint64_t dev_tools_film_close(uint64_t end) {
    @autoreleasepool {
        if (!g_writer) return ENCODER_FAILED;
        AVAssetWriter *writer = g_writer;
        [g_input markAsFinished];
        [writer endSessionAtSourceTime:time_of(end)];
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        [writer finishWritingWithCompletionHandler:^{ dispatch_semaphore_signal(done); }];
        long late = dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, LONGEST_WAIT_MS * (int64_t)NSEC_PER_MSEC));
        forget();
        return late == 0 && writer.status == 2 /* AVAssetWriterStatusCompleted */ ? FINE : ENCODER_FAILED;
    }
}
