#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#import <VideoToolbox/VideoToolbox.h>
#include "../mailbox.h"

typedef struct {
    bool avc;
    CMVideoFormatDescriptionRef format;
    VTDecompressionSessionRef session;
} Tile;

bool cv_tile_byte_stream(void) { return false; }
uint64_t cv_tile_open(bool avc) {
    Tile *t = calloc(1, sizeof(Tile));
    if (t) t->avc = avc;
    return (uintptr_t)t;
}

static void reset(Tile *t) {
    if (t->session) {
        VTDecompressionSessionInvalidate(t->session);
        CFRelease(t->session);
    }
    if (t->format) CFRelease(t->format);
    *t = (Tile){.avc = t->avc};
}

bool cv_tile_hardware(uint64_t handle) {
    Tile *t = (Tile *)(uintptr_t)handle;
    CFTypeRef value = NULL;
    if (!t || !t->session || VTSessionCopyProperty(t->session,
            kVTDecompressionPropertyKey_UsingHardwareAcceleratedVideoDecoder, NULL, &value)) return false;
    bool enabled = value == kCFBooleanTrue;
    if (value) CFRelease(value);
    return enabled;
}

void cv_tile_close(uint64_t handle) {
    Tile *t = (Tile *)(uintptr_t)handle;
    if (t) reset(t);
    free(t);
}

// Blood checked every length before crossing the service boundary.
static bool configure(Tile *t, const uint8_t **bytes, size_t *length) {
    const uint8_t *sets[3];
    size_t sizes[3], count = 0;
    while (*length >= 6) {
        const uint8_t *p = *bytes;
        unsigned type = (p[4] >> 1) & 63;
        unsigned avc = p[4] & 31;
        if (t->avc ? (avc != 7 && avc != 8) : (type < 32 || type > 34)) break;
        size_t n = ((size_t)p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3];
        if (count == 3 || n < 2 || n > *length - 4) return false;
        sets[count] = p + 4;
        sizes[count++] = n;
        *bytes += n + 4;
        *length -= n + 4;
    }
    if (!count) return t->session != NULL;
    CMVideoFormatDescriptionRef format = NULL;
    OSStatus status = t->avc
        ? CMVideoFormatDescriptionCreateFromH264ParameterSets(NULL, count, sets, sizes, 4, &format)
        : CMVideoFormatDescriptionCreateFromHEVCParameterSets(NULL, count, sets, sizes, 4, NULL, &format);
    if (status) return false;
    if (t->session && CMFormatDescriptionEqual(t->format, format)) {
        CFRelease(format);
        return true;
    }
    reset(t);
    NSDictionary *attrs = @{
        (__bridge NSString *)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA),
        (__bridge NSString *)kCVPixelBufferMetalCompatibilityKey: @YES,
        (__bridge NSString *)kCVPixelBufferIOSurfacePropertiesKey: @{},
    };
    t->format = format;
    if (VTDecompressionSessionCreate(NULL, format, NULL, (__bridge CFDictionaryRef)attrs, NULL, &t->session)) {
        reset(t);
        return false;
    }
    VTSessionSetProperty(t->session, kVTDecompressionPropertyKey_RealTime, kCFBooleanTrue);
    return true;
}

uint64_t cv_tile_decode(uint64_t handle, const uint8_t *bytes, uint64_t n, uint64_t w, uint64_t h) {
    @autoreleasepool {
        Tile *t = (Tile *)(uintptr_t)handle;
        size_t size = n;
        if (!t || !w || !h || w > 16384 || h > 16384 || !configure(t, &bytes, &size) || !size) return 0;
        CMBlockBufferRef block = NULL;
        CMSampleBufferRef sample = NULL;
        if (CMBlockBufferCreateWithMemoryBlock(NULL, NULL, size, NULL, NULL, 0, size, 0, &block)) return 0;
        OSStatus status = CMBlockBufferReplaceDataBytes(bytes, block, 0, size);
        if (!status) status = CMSampleBufferCreateReady(NULL, block, t->format, 1, 0, NULL, 1, &size, &sample);
        CFRelease(block);
        if (status) return 0;
        __block CVPixelBufferRef picture = NULL;
        // The output handler runs before this returns, because no flag asks for anything else.
        status = VTDecompressionSessionDecodeFrameWithOutputHandler(t->session, sample, 0, NULL,
            ^(OSStatus result, VTDecodeInfoFlags flags, CVImageBufferRef image, CMTime pts, CMTime duration) {
                if (!result && image && !picture && CVPixelBufferGetWidth(image) == w &&
                    CVPixelBufferGetHeight(image) == h) picture = CVPixelBufferRetain(image);
            });
        CFRelease(sample);
        if (status && picture) { CVPixelBufferRelease(picture); picture = NULL; }
        return (uintptr_t)picture;
    }
}

// An image is a CVPixelBuffer in BGRA over an IOSurface, so that the window draws it without a copy.

void cv_image_release(uint64_t image) { CVPixelBufferRelease((CVPixelBufferRef)(uintptr_t)image); }

uint64_t cv_image_size(uint64_t image) {
    CVPixelBufferRef b = (CVPixelBufferRef)(uintptr_t)image;
    return b ? (uint64_t)CVPixelBufferGetWidth(b) << 32 | CVPixelBufferGetHeight(b) : 0;
}

bool cv_image_pixels(uint64_t image, uint8_t *out, uint64_t length) {
    CVPixelBufferRef b = (CVPixelBufferRef)(uintptr_t)image;
    if (!b || CVPixelBufferLockBaseAddress(b, kCVPixelBufferLock_ReadOnly)) return false;
    size_t w = CVPixelBufferGetWidth(b), h = CVPixelBufferGetHeight(b), stride = CVPixelBufferGetBytesPerRow(b);
    const uint8_t *base = CVPixelBufferGetBaseAddress(b);
    bool fits = length == w * h * 4;
    for (size_t y = 0; fits && y < h; ++y) {
        const uint8_t *in = base + y * stride;
        for (size_t x = 0; x < w; ++x, in += 4, out += 4) {
            out[0] = in[2]; out[1] = in[1]; out[2] = in[0]; out[3] = 255;
        }
    }
    CVPixelBufferUnlockBaseAddress(b, kCVPixelBufferLock_ReadOnly);
    return fits;
}

bool cv_image_sample(uint64_t image, uint64_t columns, uint64_t rows, uint8_t *out, uint64_t length) {
    CVPixelBufferRef b = (CVPixelBufferRef)(uintptr_t)image;
    if (!b || !columns || !rows || length != columns * rows * 4) return false;
    if (CVPixelBufferLockBaseAddress(b, kCVPixelBufferLock_ReadOnly)) return false;
    size_t w = CVPixelBufferGetWidth(b), h = CVPixelBufferGetHeight(b), stride = CVPixelBufferGetBytesPerRow(b);
    const uint8_t *base = CVPixelBufferGetBaseAddress(b);
    for (uint64_t row = 0; base && row < rows; ++row) {
        const uint8_t *line = base + (row * 2 + 1) * h / (rows * 2) * stride;
        for (uint64_t column = 0; column < columns; ++column, out += 4) {
            const uint8_t *in = line + (column * 2 + 1) * w / (columns * 2) * 4;
            out[0] = in[2]; out[1] = in[1]; out[2] = in[0]; out[3] = 255;
        }
    }
    CVPixelBufferUnlockBaseAddress(b, kCVPixelBufferLock_ReadOnly);
    return base;
}

// What joins strips. All viewers share the queue. Each size has a pool, and only the last one is kept.
typedef struct {
    size_t width, height;
    CVPixelBufferPoolRef pool;
} Pool;

static id<MTLCommandQueue> queue(void) {
    static id<MTLCommandQueue> shared;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ shared = [MTLCreateSystemDefaultDevice() newCommandQueue]; });
    return shared;
}

static CVPixelBufferRef blank(size_t w, size_t h) {
    static Pool last;
    static NSObject *lock;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ lock = [NSObject new]; });
    @synchronized(lock) {
        if (last.width != w || last.height != h) {
            CVPixelBufferPoolRelease(last.pool);
            last = (Pool){w, h, NULL};
            NSDictionary *attrs = @{
                (__bridge NSString *)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA),
                (__bridge NSString *)kCVPixelBufferWidthKey: @(w), (__bridge NSString *)kCVPixelBufferHeightKey: @(h),
                (__bridge NSString *)kCVPixelBufferMetalCompatibilityKey: @YES,
                (__bridge NSString *)kCVPixelBufferIOSurfacePropertiesKey: @{},
            };
            CVPixelBufferPoolCreate(NULL, NULL, (__bridge CFDictionaryRef)attrs, &last.pool);
        }
        CVPixelBufferRef out = NULL;
        if (last.pool) CVPixelBufferPoolCreatePixelBuffer(NULL, last.pool, &out);
        return out;
    }
}

static id<MTLTexture> texture(CVPixelBufferRef b, MTLTextureUsage usage) {
    IOSurfaceRef surface = CVPixelBufferGetIOSurface(b);
    if (!surface || !queue()) return nil;
    MTLTextureDescriptor *d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
        width:CVPixelBufferGetWidth(b) height:CVPixelBufferGetHeight(b) mipmapped:NO];
    d.usage = usage;
    return [queue().device newTextureWithDescriptor:d iosurface:surface plane:0];
}

// One below the other. The strips stay with the caller. A single one is the picture already.
uint64_t cv_image_join(const uint64_t *strips, uint64_t count) {
    @autoreleasepool {
        size_t width = 0, height = 0;
        for (uint64_t n = 0; n < count; ++n) {
            CVPixelBufferRef b = (CVPixelBufferRef)(uintptr_t)strips[n];
            if (!b || (width && CVPixelBufferGetWidth(b) != width)) return 0;
            width = CVPixelBufferGetWidth(b);
            height += CVPixelBufferGetHeight(b);
        }
        if (!count) return 0;
        if (count == 1) return (uintptr_t)CVPixelBufferRetain((CVPixelBufferRef)(uintptr_t)strips[0]);
        CVPixelBufferRef whole = blank(width, height);
        if (!whole) return 0;
        id<MTLTexture> to = texture(whole, MTLTextureUsageShaderRead | MTLTextureUsageRenderTarget);
        id<MTLCommandBuffer> work = [queue() commandBuffer];
        id<MTLBlitCommandEncoder> blit = [work blitCommandEncoder];
        bool ok = to && blit;
        size_t y = 0;
        for (uint64_t n = 0; n < count; ++n) {
            id<MTLTexture> from = texture((CVPixelBufferRef)(uintptr_t)strips[n], MTLTextureUsageShaderRead);
            ok = ok && from;
            if (ok) [blit copyFromTexture:from sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0, 0, 0)
                sourceSize:MTLSizeMake(from.width, from.height, 1) toTexture:to destinationSlice:0 destinationLevel:0
                destinationOrigin:MTLOriginMake(0, y, 0)];
            y += from.height;
        }
        [blit endEncoding];
        [work commit];
        // The window reads the surface from a queue of its own, which doesn't wait for this one.
        [work waitUntilCompleted];
        if (ok && work.status == MTLCommandBufferStatusCompleted) return (uintptr_t)whole;
        CVPixelBufferRelease(whole);
        return 0;
    }
}
