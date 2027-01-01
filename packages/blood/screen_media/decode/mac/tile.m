#import <Foundation/Foundation.h>
#import <VideoToolbox/VideoToolbox.h>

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
    NSDictionary *attrs = @{(__bridge NSString *)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA)};
    t->format = format;
    if (VTDecompressionSessionCreate(NULL, format, NULL, (__bridge CFDictionaryRef)attrs, NULL, &t->session)) {
        reset(t);
        return false;
    }
    VTSessionSetProperty(t->session, kVTDecompressionPropertyKey_RealTime, kCFBooleanTrue);
    return true;
}

static bool copy_pixels(CVPixelBufferRef image, uint64_t w, uint64_t h, uint8_t *out) {
    if (!image || CVPixelBufferGetWidth(image) != w || CVPixelBufferGetHeight(image) != h ||
        CVPixelBufferGetPixelFormatType(image) != kCVPixelFormatType_32BGRA ||
        CVPixelBufferLockBaseAddress(image, kCVPixelBufferLock_ReadOnly)) return false;
    const uint8_t *base = CVPixelBufferGetBaseAddress(image);
    size_t stride = CVPixelBufferGetBytesPerRow(image);
    for (size_t y = 0; y < h; ++y) {
        const uint8_t *in = base + y * stride;
        for (size_t x = 0; x < w; ++x, in += 4, out += 4) {
            out[0] = in[2]; out[1] = in[1]; out[2] = in[0]; out[3] = 255;
        }
    }
    CVPixelBufferUnlockBaseAddress(image, kCVPixelBufferLock_ReadOnly);
    return true;
}

bool cv_tile_decode(uint64_t handle, const uint8_t *bytes, uint64_t n, uint64_t w, uint64_t h,
                    uint8_t *out, uint64_t length) {
    @autoreleasepool {
        Tile *t = (Tile *)(uintptr_t)handle;
        size_t size = n;
        if (!t || !w || !h || w > 16384 || h > 16384 || length != w * h * 4 ||
            !configure(t, &bytes, &size) || !size) return false;
        CMBlockBufferRef block = NULL;
        CMSampleBufferRef sample = NULL;
        if (CMBlockBufferCreateWithMemoryBlock(NULL, NULL, size, NULL, NULL, 0, size, 0, &block)) return false;
        OSStatus status = CMBlockBufferReplaceDataBytes(bytes, block, 0, size);
        if (!status) status = CMSampleBufferCreateReady(NULL, block, t->format, 1, 0, NULL, 1, &size, &sample);
        CFRelease(block);
        if (status) return false;
        __block bool copied = false;
        // Synchronous mode keeps the output buffer borrowed only during this call.
        status = VTDecompressionSessionDecodeFrameWithOutputHandler(t->session, sample, 0, NULL,
            ^(OSStatus result, VTDecodeInfoFlags flags, CVImageBufferRef image, CMTime pts, CMTime duration) {
                if (!result) copied = copy_pixels(image, w, h, out);
            });
        CFRelease(sample);
        return !status && copied;
    }
}
