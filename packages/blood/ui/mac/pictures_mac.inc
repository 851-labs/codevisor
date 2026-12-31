// Named pictures: painted off the main thread or by a shader, kept while something shows them, and drawn as
// images. `View.picture` asks for each one in every frame; see `ui_pictures.h` for who paints.
// `picture_sources_mac.inc` has those that somebody else makes.

#include "ui_pictures.h"

#define PICTURE_BYTES (96u * 1024u * 1024u)
// Names take memory too, when many of them share their pixels.
#define PICTURE_COUNT 4096u
#define PICTURE_SIDE 4096u
#define PICTURE_SOURCES 32u
static const char picture_tag[] = "picture ";

static struct { const char *name; const char *source; size_t length; } picture_shaders[PICTURE_SOURCES];
static uint32_t picture_shader_count;

void ui_picture_shader(const char *name, const char *source, size_t length) {
    if (picture_shader_count < PICTURE_SOURCES) {
        picture_shaders[picture_shader_count].name = name;
        picture_shaders[picture_shader_count].source = source;
        picture_shaders[picture_shader_count++].length = length;
    }
}

@class UiPictures;
/// What images sample. Pictures that came out equal share one.
@interface UiPixels : NSObject {
@public
    id<MTLTexture> texture;
    /// Whether it is Display P3 and not sRGB. Both have the same curve and take the same memory.
    bool p3;
    uint64_t bytes;
    /// How much all of them take, in the window's pictures.
    UiPictures *all;
}
@end

/// One picture at one size. Workers and the render thread share its fields under the lock of `UiPictures`.
@interface UiPicture : NSObject {
@public
    uint32_t width, height;
    uint64_t frame;
    int shader, source;
    float want[4], drawn[4];
    bool hold, painted;
    /// The frame in which its shader drew last, and whether that was the first time.
    uint32_t drawn_in;
    bool first;
    UiPixels *pixels;
    /// What a shader draws into.
    id<MTLTexture> target;
    /// What shows until then: the picture that had its place before, or else the one with this number.
    UiPixels *before;
    uint32_t until, same;
    /// For a source.
    float scale;
    bool asked;
}
@end
@implementation UiPicture
@end

@interface UiPictures : NSObject {
@public
    NSMutableDictionary<NSNumber *, UiPicture *> *all;
    NSMutableDictionary<NSNumber *, id<MTLRenderPipelineState>> *pipelines;
    /// The last picture of each place.
    NSMutableDictionary<NSNumber *, NSNumber *> *last;
    /// By what they show.
    NSMapTable<NSNumber *, UiPixels *> *shared;
    /// What this frame still waits for, where pictures must be there.
    NSMutableArray *waited;
    dispatch_queue_t queue, arrivals;
    uint64_t frame;
    _Atomic uint64_t bytes;
    bool closed;
}
@end
@implementation UiPixels
- (void)dealloc { atomic_fetch_sub(&all->bytes, bytes); }
@end
@implementation UiPictures
- (instancetype)init {
    if ((self = [super init])) {
        all = [NSMutableDictionary dictionary];
        pipelines = [NSMutableDictionary dictionary];
        last = [NSMutableDictionary dictionary];
        waited = [NSMutableArray array];
        shared = [NSMapTable strongToWeakObjectsMapTable];
        arrivals = dispatch_queue_create("blood.ui.pictures.arrivals", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0));
        queue = dispatch_queue_create("blood.ui.pictures", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0));
    }
    return self;
}
@end

static UiPixels *picture_pixels(UiPictures *all, id<MTLTexture> texture, bool p3) {
    UiPixels *p = [UiPixels new];
    p->texture = texture;
    p->p3 = p3;
    p->bytes = (uint64_t)texture.width * texture.height * 4u;
    p->all = all;
    atomic_fetch_add(&all->bytes, p->bytes);
    return p;
}

/// Asks for a frame, now that there is something new to show.
static void picture_arrived(UiMetal *m) {
    pthread_mutex_lock(&m->icon_mu);
    void (*cb)(void *) = m->icon_ready_cb;
    void *ctx = m->icon_ready_ctx;
    pthread_mutex_unlock(&m->icon_mu);
    if (cb) cb(ctx);
}

/// A window without a screen draws each frame once, so all pictures have to be there. Not in a bench.
static bool pictures_must_be_there(const UiMetal *m) { return m->headless && !atomic_load(&g_ui_pictures_late); }

/// Runs `work` away from the main thread and then asks for a frame. Where pictures must be there it runs at once.
static void picture_later(UiMetal *m, dispatch_block_t work) {
    if (pictures_must_be_there(m)) { work(); return; }
    dispatch_async(m->pictures->queue, ^{
        if (atomic_load(&m->icon_shutdown)) return;
        @autoreleasepool { work(); }
        picture_arrived(m);
    });
}

/// The first image of `source`, turned as it says and no larger than needed for `w` by `h`.
static CGImageRef picture_decode(CGImageSourceRef source, uint32_t w, uint32_t h) {
    NSDictionary *how = @{ (id)kCGImageSourceCreateThumbnailFromImageAlways: @YES, (id)kCGImageSourceCreateThumbnailWithTransform: @YES,
        (id)kCGImageSourceThumbnailMaxPixelSize: @(MAX(w, h)) };
    return CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)how);
}

static void picture_fill(CGContextRef c, CGImageRef image, uint32_t w, uint32_t h) {
    CGContextTranslateCTM(c, 0, h);
    CGContextScaleCTM(c, 1, -1);
    CGContextSetInterpolationQuality(c, kCGInterpolationHigh);
    CGContextDrawImage(c, CGRectMake(0, 0, w, h), image);
}

bool ui_picture_draw(CGContextRef c, CGImageSourceRef source, uint32_t w, uint32_t h) {
    CGImageRef image = picture_decode(source, w, h);
    if (!image) return false;
    picture_fill(c, image, w, h);
    CGImageRelease(image);
    return true;
}

/// A bitmap with the image in the file at `path`, or NULL. Nothing of it is run or followed.
static CGContextRef picture_file(const char *path, uint32_t w, uint32_t h) {
    CFURLRef url = CFURLCreateFromFileSystemRepresentation(NULL, (const UInt8 *)path, (CFIndex)strlen(path), false);
    CGImageSourceRef file = url ? CGImageSourceCreateWithURL(url, NULL) : NULL;
    if (url) CFRelease(url);
    CGImageRef image = file ? picture_decode(file, w, h) : NULL;
    if (file) CFRelease(file);
    CGContextRef c = image ? ui_picture_context_for(image, w, h) : NULL;
    if (c) picture_fill(c, image, w, h);
    CGImageRelease(image);
    return c;
}

static CGContextRef picture_context(uint32_t w, uint32_t h, bool p3) {
    CGColorSpaceRef space = CGColorSpaceCreateWithName(p3 ? kCGColorSpaceDisplayP3 : kCGColorSpaceSRGB);
    CGContextRef c = CGBitmapContextCreate(NULL, w, h, 8, (size_t)w * 4u, space, (CGBitmapInfo)kCGImageAlphaPremultipliedFirst | (CGBitmapInfo)kCGBitmapByteOrder32Little);
    CGColorSpaceRelease(space);
    if (!c) return NULL;
    CGContextTranslateCTM(c, 0, h);
    CGContextScaleCTM(c, 1, -1);
    return c;
}

CGContextRef ui_picture_context(uint32_t w, uint32_t h) { return picture_context(w, h, false); }

CGContextRef ui_picture_context_for(CGImageRef image, uint32_t w, uint32_t h) {
    CGColorSpaceRef space = CGImageGetColorSpace(image);
    return picture_context(w, h, space && CGColorSpaceIsWideGamutRGB(space));
}

static bool picture_is_p3(CGContextRef c) { return CGColorSpaceIsWideGamutRGB(CGBitmapContextGetColorSpace(c)); }

/// A bitmap with the picture `text` in it, or NULL if nothing paints it.
static CGContextRef picture_bitmap(const char *text, uint32_t w, uint32_t h) {
    if (strncmp(text, "file:", 5) == 0) return picture_file(text + 5, w, h);
    UiPicturePainter paint = NULL;
    size_t painters = 0;
    const UiPainterOffer *all = ui_offers("ui_painters", sizeof *all, &painters);
    for (size_t i = 0; i < painters && !paint; i++) {
        if (strncmp(text, all[i].prefix, strlen(all[i].prefix)) == 0) paint = all[i].paint;
    }
    if (!paint) return NULL;
    CGContextRef c = ui_picture_context(w, h);
    if (!c) return NULL;
    if (paint(c, text, w, h)) return c;
    CGContextRelease(c);
    return NULL;
}

CGImageRef ui_picture_image(const char *name, uint32_t w, uint32_t h) {
    CGContextRef c = w > 0 && h > 0 ? picture_bitmap(name, w, h) : NULL;
    if (!c) return NULL;
    CGImageRef image = CGBitmapContextCreateImage(c);
    CGContextRelease(c);
    return image;
}

static id<MTLTexture> picture_upload(id<MTLDevice> device, CGContextRef c) {
    NSUInteger w = CGBitmapContextGetWidth(c), h = CGBitmapContextGetHeight(c);
    MTLTextureDescriptor *d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm_sRGB width:w height:h mipmapped:NO];
    d.storageMode = cpu_tex_storage_mode(device);
    id<MTLTexture> texture = [device newTextureWithDescriptor:d];
    [texture replaceRegion:MTLRegionMake2D(0, 0, w, h) mipmapLevel:0 withBytes:CGBitmapContextGetData(c) bytesPerRow:CGBitmapContextGetBytesPerRow(c)];
    return texture;
}

static void picture_paint(UiMetal *m, UiPicture *p, NSString *name) {
    uint32_t w = p->width, h = p->height;
    CGContextRef c = picture_bitmap(name.UTF8String, w, h);
    if (!c) return;
    id<MTLTexture> texture = picture_upload(m->device, c);
    @synchronized(m->pictures) { p->pixels = texture ? picture_pixels(m->pictures, texture, picture_is_p3(c)) : nil; }
    CGContextRelease(c);
}

static void picture_compile(UiMetal *m, int shader) {
    NSString *source = [[NSString alloc] initWithBytes:picture_shaders[shader].source length:picture_shaders[shader].length encoding:NSUTF8StringEncoding];
    NSError *error = nil;
    id<MTLLibrary> library = source ? [m->device newLibraryWithSource:source options:nil error:&error] : nil;
    MTLRenderPipelineDescriptor *d = [MTLRenderPipelineDescriptor new];
    d.vertexFunction = [library newFunctionWithName:@"pictureVertex"];
    d.fragmentFunction = [library newFunctionWithName:@"pictureFragment"];
    d.colorAttachments[0].pixelFormat = MTLPixelFormatBGRA8Unorm;
    id<MTLRenderPipelineState> state = d.vertexFunction && d.fragmentFunction ? [m->device newRenderPipelineStateWithDescriptor:d error:&error] : nil;
    if (!state) fprintf(stderr, "ui metal: no shader for the picture %s: %s\n", picture_shaders[shader].name, error.localizedDescription.UTF8String ?: "");
    else @synchronized(m->pictures) { m->pictures->pipelines[@(shader)] = state; }
}

struct CGImage *ui_metal_picture_image(UiMetal *m, uint32_t number) {
    if (!m || !m->pictures) return NULL;
    id<MTLTexture> from = nil;
    bool p3 = false;
    @synchronized(m->pictures) {
        UiPicture *p = m->pictures->all[@(number)];
        from = p && p->pixels ? p->pixels->texture : nil;
        p3 = from && p->pixels->p3;
    }
    // The pixels of a shader stay on the GPU.
    if (from.storageMode == MTLStorageModePrivate) return NULL;
    CGContextRef c = from ? picture_context((uint32_t)from.width, (uint32_t)from.height, p3) : NULL;
    if (!c) return NULL;
    [from getBytes:CGBitmapContextGetData(c) bytesPerRow:CGBitmapContextGetBytesPerRow(c) fromRegion:MTLRegionMake2D(0, 0, from.width, from.height) mipmapLevel:0];
    CGImageRef image = CGBitmapContextCreateImage(c);
    CGContextRelease(c);
    return image;
}

/// Drops what the last frame didn't show, the oldest first, once all of it takes too much memory. It goes on to a bit
/// less than the limit, so that a long scroll doesn't sort them for every new one.
static void pictures_trim(UiPictures *all) {
    if (atomic_load(&all->bytes) <= PICTURE_BYTES && all->all.count <= PICTURE_COUNT) return;
    NSArray<NSNumber *> *oldest = [all->all keysSortedByValueUsingComparator:^NSComparisonResult(UiPicture *a, UiPicture *b) {
        return a->frame < b->frame ? NSOrderedAscending : a->frame > b->frame ? NSOrderedDescending : NSOrderedSame;
    }];
    for (NSNumber *id in oldest) {
        UiPicture *p = all->all[id];
        if (p->frame + 1 >= all->frame) return;
        if (atomic_load(&all->bytes) <= PICTURE_BYTES / 8u * 7u && all->all.count <= PICTURE_COUNT / 8u * 7u) return;
        if ([all->last[@(p->same)] isEqual:id]) [all->last removeObjectForKey:@(p->same)];
        @autoreleasepool { [all->all removeObjectForKey:id]; }
    }
}

#include "picture_sources_mac.inc"

static bool picture_request(const uint8_t *text, uint32_t len) {
    return len > sizeof(picture_tag) && memcmp(text, picture_tag, sizeof(picture_tag) - 1) == 0;
}

/// Takes one request of `View.picture`.
static void picture_want(UiMetal *m, const uint8_t *bytes, uint32_t len) {
    char text[4097];
    if (len >= sizeof(text)) return;
    memcpy(text, bytes, len);
    text[len] = 0;
    unsigned id = 0, w = 0, h = 0, hold = 0, until = 0, same = 0;
    float n[4] = { 0 };
    int at = 0;
    if (sscanf(text + sizeof(picture_tag) - 1, "%u %u %u %u %f %f %f %f %u %u %n", &id, &w, &h, &hold, &n[0], &n[1], &n[2], &n[3], &until, &same, &at) < 10 || at == 0) return;
    if (w == 0 || h == 0 || w > PICTURE_SIDE || h > PICTURE_SIDE) return;
    NSString *name = [NSString stringWithUTF8String:text + sizeof(picture_tag) - 1 + at];
    if (name.length == 0) return;
    UiPictures *all = m->pictures;
    UiPicture *p = all->all[@(id)];
    if (!p) {
        p = [UiPicture new];
        p->width = w;
        p->height = h;
        p->shader = -1;
        p->frame = all->frame;
        p->until = until;
        p->same = same;
        p->source = picture_source_of(name.UTF8String);
        if (same != 0) {
            UiPicture *old = all->last[@(same)] ? all->all[all->last[@(same)]] : nil;
            if (old) p->before = old->pixels ?: old->before;
            all->last[@(same)] = @(id);
        }
        for (uint32_t i = 0; i < picture_shader_count; i++) if (strcmp(picture_shaders[i].name, name.UTF8String) == 0) p->shader = (int)i;
        all->all[@(id)] = p;
        pictures_trim(all);
        int shader = p->shader;
        if (p->source >= 0) {}  // Asked below.
        else if (shader < 0) picture_later(m, ^{ picture_paint(m, p, name); });
        else if (!all->pipelines[@(shader)]) picture_later(m, ^{ if (!m->pictures->pipelines[@(shader)]) picture_compile(m, shader); });
    }
    p->frame = all->frame;
    p->hold = hold != 0;
    memcpy(p->want, n, sizeof(n));
    if (p->source >= 0 && (!p->asked || p->scale != m->scale)) picture_ask(m, p, name);
}

/// Takes every request in a frame.
static void pictures_collect(UiMetal *m, const IconRun *icons, uint32_t count, const uint8_t *text, uint64_t text_len) {
    if (!icons || !text) return;
    for (uint32_t i = 0; i < count; i++) {
        const IconRun *run = &icons[i];
        if ((run->kind & (uint8_t)UI_ICON_KIND_MASK) != UI_ICON_PREWARM || (uint64_t)run->byte_off + run->byte_len > text_len) continue;
        if (!picture_request(text + run->byte_off, run->byte_len)) continue;
        if (!m->pictures) m->pictures = [UiPictures new];
        @synchronized(m->pictures) {
            if (m->pictures_frame != m->frame_ix) { m->pictures->frame++; m->pictures_frame = m->frame_ix; }
            picture_want(m, text + run->byte_off, run->byte_len);
        }
    }
    if (m->pictures) pictures_wait(m->pictures);
}

/// Lets the shaders draw what changed, ahead of the passes that sample it.
static void pictures_encode(UiMetal *m, id<MTLCommandBuffer> cb) {
    if (!m->pictures) return;
    @synchronized(m->pictures) {
        for (UiPicture *p in m->pictures->all.allValues) {
            if (p->shader < 0 || p->frame != m->pictures->frame) continue;
            if (p->painted && (p->hold || memcmp(p->want, p->drawn, sizeof(p->want)) == 0)) continue;
            id<MTLRenderPipelineState> state = m->pictures->pipelines[@(p->shader)];
            if (!state) continue;
            if (!p->target) {
                MTLTextureDescriptor *d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm width:p->width height:p->height mipmapped:NO];
                d.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead | MTLTextureUsagePixelFormatView;
                d.storageMode = MTLStorageModePrivate;
                p->target = [m->device newTextureWithDescriptor:d];
                id<MTLTexture> view = [p->target newTextureViewWithPixelFormat:MTLPixelFormatBGRA8Unorm_sRGB];
                p->pixels = view ? picture_pixels(m->pictures, view, false) : nil;
            }
            if (!p->pixels) continue;
            MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
            pass.colorAttachments[0].texture = p->target;
            pass.colorAttachments[0].loadAction = MTLLoadActionDontCare;
            pass.colorAttachments[0].storeAction = MTLStoreActionStore;
            id<MTLRenderCommandEncoder> enc = [cb renderCommandEncoderWithDescriptor:pass];
            if (!enc) continue;
            simd_float4 first = { (float)p->width, (float)p->height, p->want[0], p->want[1] }, second = { p->want[2], p->want[3], 0, 0 };
            [enc setRenderPipelineState:state];
            [enc setFragmentBytes:&first length:sizeof(first) atIndex:0];
            [enc setFragmentBytes:&second length:sizeof(second) atIndex:1];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
            [enc endEncoding];
            memcpy(p->drawn, p->want, sizeof(p->want));
            p->first = !p->painted;
            p->painted = true;
            p->drawn_in = m->frame_ix;
            m->pictures_drew = true;
        }
    }
}

/// What the shaders drew in a frame that never reached the GPU isn't there, and is drawn again. `all` is for a frame
/// that failed later, when nobody knows which one it was.
static void pictures_forget(UiMetal *m, bool all) {
    m->pictures_drew = false;
    if (!m->pictures) return;
    @synchronized(m->pictures) {
        for (UiPicture *p in m->pictures->all.allValues) {
            if (!all && p->drawn_in != m->frame_ix) continue;
            if (all || p->first) p->painted = false;
            else p->drawn[0] = NAN;
        }
    }
}

static id<MTLTexture> picture_texture(UiMetal *m, uint32_t id, uint32_t *texels) {
    if (!m->pictures) return nil;
    @synchronized(m->pictures) {
        UiPicture *p = m->pictures->all[@(id)];
        // Until a shader's first pass its target holds nothing.
        if (!p || (p->shader >= 0 && !p->painted)) return nil;
        UiPicture *other = p->until ? m->pictures->all[@(p->until)] : nil;
        UiPixels *shown = p->pixels ?: p->before ?: (other ? other->pixels : nil);
        if (!shown) return nil;
        *texels = TEXELS_PREMULTIPLIED | (shown->p3 ? TEXELS_P3 : 0u);
        return shown->texture;
    }
}

static void pictures_close(UiMetal *m) {
    if (!m->pictures) return;
    @synchronized(m->pictures) { m->pictures->closed = true; }
    dispatch_sync(m->pictures->queue, ^{});
    dispatch_sync(m->pictures->arrivals, ^{});
    // The pixels know the pictures they belong to.
    @synchronized(m->pictures) { [m->pictures->all removeAllObjects]; }
    m->pictures = nil;
}
