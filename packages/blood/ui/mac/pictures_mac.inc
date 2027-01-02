// Named pictures: painted off the main thread or by a shader, kept while something shows them, and drawn as
// images. `View.picture` asks for each one in every frame; see `ui_pictures.h` for who paints.
// `picture_sources_mac.inc` has those that somebody else makes.

#include <errno.h>
#include <sys/stat.h>
#include "ui_pictures.h"

#define PICTURE_BYTES (96u * 1024u * 1024u)
// Names take memory too, when many of them share their pixels.
#define PICTURE_COUNT 4096u
#define PICTURE_SIDE 4096u
#define PICTURE_SOURCES 32u
static const char picture_tag[] = "picture ";
// What a request says about itself.
#define PICTURE_HOLD 1u
#define PICTURE_FADES 2u
#define PICTURE_FITS 4u
// A place that was empty for less than this is filled at once. Otherwise the picture fades in, on a spring without a
// bounce that takes this long (`FADE` in packages/blood/kit/motion.blood), and is drawn again so often meanwhile.
static const uint64_t PICTURE_MOMENT_NS = 50000000uLL, PICTURE_STEP_NS = 8333333uLL;
static const float PICTURE_FADE_S = 0.2f;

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

@class UiPicture;
/// All pictures of one thing: at other sizes, and before it changed.
@interface UiPictureLine : NSObject {
@public
    __weak UiPicture *newest;
    /// The one with pixels that shows in place of one without: the largest, but none from before the last change.
    __weak UiPicture *best;
}
@end
@implementation UiPictureLine
@end

/// One picture at one size. Workers and the render thread share its fields under the lock of `UiPictures`.
@interface UiPicture : NSObject {
@public
    uint32_t width, height;
    uint64_t frame;
    int shader, source;
    float want[4], drawn[4];
    bool hold, fades, fits, painted;
    /// Since when its place shows empty, up to which frame, and since when it fades in. 0 is not.
    uint64_t empty_ns, empty_frame, fade_ns;
    /// The frame in which its shader drew last, and whether that was the first time.
    uint32_t drawn_in;
    bool first;
    UiPixels *pixels;
    /// What a shader draws into.
    id<MTLTexture> target;
    /// What shows until then: another one of the same thing, or else the picture with this number.
    UiPictureLine *line;
    uint32_t until;
    NSString *name;
    /// Somebody was asked to paint it, and gave the last pixels it gets. A source can give an icon first.
    bool asked, done;
    /// The number of `line`, and the last frame that wanted this picture.
    uint32_t same, wanted_in;
    /// For a source.
    float scale;
}
@end
@implementation UiPicture
@end

@interface UiPictures : NSObject {
@public
    NSMutableDictionary<NSNumber *, UiPicture *> *all;
    NSMutableDictionary<NSNumber *, id<MTLRenderPipelineState>> *pipelines;
    /// By the number that the pictures of one thing share. The pictures keep them.
    NSMapTable<NSNumber *, UiPictureLine *> *lines;
    /// The lines whose picture could not be drawn when that was last tried.
    NSMutableSet<NSNumber *> *failed;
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
        lines = [NSMapTable strongToWeakObjectsMapTable];
        failed = [NSMutableSet set];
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

/// Lets `p` stand in for others of its line, now that it has pixels. Under the lock.
static void picture_offer(UiPicture *p) {
    UiPictureLine *line = p->line;
    UiPicture *best = line ? line->best : nil;
    if (!line || !p->pixels || best == p) return;
    bool same = best && [best->name isEqualToString:p->name];
    // After a change the last picture stays until the new one is done, and what was asked for before the change is old.
    if (best && !same && (!p->done || (line->newest && ![line->newest->name isEqualToString:p->name]))) return;
    if (best && best->pixels && same && (best->done != p->done ? best->done : best->pixels->bytes > p->pixels->bytes)) return;
    line->best = p;
}

/// What shows for `p` now, or nil. Under the lock.
static UiPixels *picture_shown(UiPictures *all, UiPicture *p) {
    if (p->pixels && p->done) return p->pixels;
    UiPicture *best = p->line ? p->line->best : nil, *other = p->until ? all->all[@(p->until)] : nil;
    // A small one stretched far looks worse than the picture that stands for many.
    if (best && best != p && best->pixels && (best->done || !p->pixels) && (!p->until || best->width * 2u >= p->width)) {
        // It stays as long as something shows it.
        best->frame = MAX(best->frame, p->frame);
        return best->pixels;
    }
    return p->pixels ?: (other ? other->pixels : nil);
}

/// Asks for a frame, now that there is something new to show.
static void picture_arrived(UiMetal *m) {
    pthread_mutex_lock(&m->icon_mu);
    void (*cb)(void *) = m->icon_ready_cb;
    void *ctx = m->icon_ready_ctx;
    pthread_mutex_unlock(&m->icon_mu);
    if (cb) cb(ctx);
}

/// The same from another thread than the renderer's, or `after_ns` later, unless the window is gone by then.
static void picture_tell(UiMetal *m, UiPictures *all, uint64_t after_ns) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)after_ns), all->arrivals, ^{
        bool closed;
        @synchronized(all) { closed = all->closed; }
        if (!closed && !atomic_load(&m->icon_shutdown)) picture_arrived(m);
    });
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

static CGContextRef picture_context(uint32_t w, uint32_t h, bool p3) {
    CGColorSpaceRef space = CGColorSpaceCreateWithName(p3 ? kCGColorSpaceDisplayP3 : kCGColorSpaceSRGB);
    CGContextRef c = CGBitmapContextCreate(NULL, w, h, 8, (size_t)w * 4u, space, (CGBitmapInfo)kCGImageAlphaPremultipliedFirst | (CGBitmapInfo)kCGBitmapByteOrder32Little);
    CGColorSpaceRelease(space);
    if (!c) return NULL;
    CGContextTranslateCTM(c, 0, h);
    CGContextScaleCTM(c, 1, -1);
    return c;
}

/// Draws the image whole in the middle of `w` by `h` and no larger than it is, which is two of our pixels for each of its own.
static void picture_fit(CGContextRef c, CGImageRef image, uint32_t w, uint32_t h) {
    CGFloat iw = CGImageGetWidth(image), ih = CGImageGetHeight(image), scale = MIN(2.0, MIN(w / iw, h / ih));
    uint32_t fw = (uint32_t)MAX(1.0, round(iw * scale)), fh = (uint32_t)MAX(1.0, round(ih * scale));
    CGContextTranslateCTM(c, (w - MIN(w, fw)) / 2u, (h - MIN(h, fh)) / 2u);
    picture_fill(c, image, fw, fh);
}

/// A bitmap with the image in the file at `path`, or NULL. Nothing of it is run or followed.
static CGContextRef picture_file(const char *path, uint32_t w, uint32_t h, bool fits) {
    CFURLRef url = CFURLCreateFromFileSystemRepresentation(NULL, (const UInt8 *)path, (CFIndex)strlen(path), false);
    CGImageSourceRef file = url ? CGImageSourceCreateWithURL(url, NULL) : NULL;
    if (url) CFRelease(url);
    CGImageRef image = file ? picture_decode(file, w, h) : NULL;
    if (file) CFRelease(file);
    CGContextRef c = image ? ui_picture_context_for(image, w, h) : NULL;
    if (c && fits) picture_fit(c, image, w, h);
    else if (c) picture_fill(c, image, w, h);
    CGImageRelease(image);
    return c;
}

CGContextRef ui_picture_context(uint32_t w, uint32_t h) { return picture_context(w, h, false); }

CGContextRef ui_picture_context_for(CGImageRef image, uint32_t w, uint32_t h) {
    CGColorSpaceRef space = CGImageGetColorSpace(image);
    return picture_context(w, h, space && CGColorSpaceIsWideGamutRGB(space));
}

static bool picture_is_p3(CGContextRef c) { return CGColorSpaceIsWideGamutRGB(CGBitmapContextGetColorSpace(c)); }

static bool picture_is_file(const char *text) { return strncmp(text, "file:", 5) == 0; }

static UiPicturePainter picture_painter(const char *text) {
    size_t painters = 0;
    const UiPainterOffer *all = ui_offers("ui_painters", sizeof *all, &painters);
    for (size_t i = 0; i < painters; i++) {
        if (strncmp(text, all[i].prefix, strlen(all[i].prefix)) == 0) return all[i].paint;
    }
    return NULL;
}

/// Why there is no bitmap of `text`, or 0 if nobody paints such pictures.
static uint32_t picture_failure(const char *text) {
    if (!picture_is_file(text)) return picture_painter(text) ? UI_PICTURE_UNREADABLE : 0u;
    struct stat there;
    return stat(text + 5, &there) != 0 && (errno == ENOENT || errno == ENOTDIR) ? UI_PICTURE_MISSING : UI_PICTURE_UNREADABLE;
}

/// A bitmap with the picture `text` in it, or NULL if nothing paints it.
static CGContextRef picture_bitmap(const char *text, uint32_t w, uint32_t h, bool fits) {
    if (picture_is_file(text)) return picture_file(text + 5, w, h, fits);
    UiPicturePainter paint = picture_painter(text);
    if (!paint) return NULL;
    CGContextRef c = ui_picture_context(w, h);
    if (!c) return NULL;
    if (paint(c, text, w, h)) return c;
    CGContextRelease(c);
    return NULL;
}

CGImageRef ui_picture_image(const char *name, uint32_t w, uint32_t h) {
    CGContextRef c = w > 0 && h > 0 ? picture_bitmap(name, w, h, false) : NULL;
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

static void picture_paint(UiMetal *m, UiPicture *p) {
    @synchronized(m->pictures) {
        // Another size took its place meanwhile, or it is out of sight. A frame that shows it asks again.
        if (p->frame + 1 < m->pictures->frame) { p->asked = false; return; }
    }
    CGContextRef c = picture_bitmap(p->name.UTF8String, p->width, p->height, p->fits);
    id<MTLTexture> texture = c ? picture_upload(m->device, c) : nil;
    uint32_t failure = c || p->same == 0u ? 0u : picture_failure(p->name.UTF8String);
    bool is_news = failure != 0u;
    @synchronized(m->pictures) {
        if (texture) p->pixels = picture_pixels(m->pictures, texture, picture_is_p3(c));
        p->done = true;
        picture_offer(p);
        NSNumber *line = @(p->same);
        if (failure) [m->pictures->failed addObject:line];
        else if (texture && [m->pictures->failed containsObject:line]) {
            [m->pictures->failed removeObject:line];
            is_news = true;
        }
    }
    CGContextRelease(c);
    if (is_news && m->picture_told) m->picture_told(m->picture_host, p->same, failure);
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
    unsigned id = 0, w = 0, h = 0, how = 0, until = 0, same = 0;
    float n[4] = { 0 };
    int at = 0;
    if (sscanf(text + sizeof(picture_tag) - 1, "%u %u %u %u %f %f %f %f %u %u %n", &id, &w, &h, &how, &n[0], &n[1], &n[2], &n[3], &until, &same, &at) < 10 || at == 0) return;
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
        p->fits = (how & PICTURE_FITS) != 0;
        p->name = name;
        p->same = same;
        p->source = picture_source_of(name.UTF8String);
        if (same != 0) {
            p->line = [all->lines objectForKey:@(same)];
            if (!p->line) {
                p->line = [UiPictureLine new];
                [all->lines setObject:p->line forKey:@(same)];
            }
            // It goes on with the fade of the one whose place it takes, and with how long that was empty.
            UiPicture *old = p->line->newest;
            if (old && old->frame + 1 >= all->frame) {
                p->empty_ns = old->empty_ns;
                p->empty_frame = old->empty_frame;
                p->fade_ns = old->fade_ns;
            }
            p->line->newest = p;
        }
        for (uint32_t i = 0; i < picture_shader_count; i++) if (strcmp(picture_shaders[i].name, name.UTF8String) == 0) p->shader = (int)i;
        all->all[@(id)] = p;
        pictures_trim(all);
        int shader = p->shader;
        if (shader >= 0 && !all->pipelines[@(shader)]) picture_later(m, ^{ if (!m->pictures->pipelines[@(shader)]) picture_compile(m, shader); });
    } else if (m->frame_ix - p->wanted_in > 1u && picture_is_file(name.UTF8String) && [all->failed containsObject:@(same)]) {
        // The file may be there again, now that the picture comes back into sight.
        p->asked = false;
    }
    p->wanted_in = m->frame_ix;
    p->frame = all->frame;
    p->hold = (how & PICTURE_HOLD) != 0;
    p->fades = (how & PICTURE_FADES) != 0;
    memcpy(p->want, n, sizeof(n));
    if (p->source >= 0) {
        if (!p->asked || p->scale != m->scale) picture_ask(m, p, name);
    } else if (p->shader < 0 && !p->asked) {
        p->asked = true;
        picture_later(m, ^{ picture_paint(m, p); });
    }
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
            p->painted = p->done = true;
            p->drawn_in = m->frame_ix;
            picture_offer(p);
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
        UiPixels *shown = picture_shown(m->pictures, p);
        if (!shown) return nil;
        *texels = TEXELS_PREMULTIPLIED | (shown->p3 ? TEXELS_P3 : 0u);
        return shown->texture;
    }
}

/// How much of a picture shows `ns` after it came.
static float picture_opacity(uint64_t ns) {
    float turns = 2.0f * (float)M_PI * (float)((double)ns / 1e9) / PICTURE_FADE_S;
    float shown = 1.0f - (1.0f + turns) * expf(-turns);
    return shown > 0.995f ? 1.0f : shown;
}

/// Lets the pictures in `images` that came late fade in, and asks for a frame as long as one does.
static void pictures_fade(UiMetal *m, ImageInst *images, uint32_t count) {
    if (!m->pictures) return;
    uint64_t now = now_ns(m);
    bool again = false;
    for (uint32_t i = 0; i < count; i++) {
        if ((images[i].image & (UI_IMAGE_EXTERNAL | UI_IMAGE_PICTURE)) != UI_IMAGE_PICTURE) continue;
        uint32_t id = images[i].image & ~UI_IMAGE_PICTURE, texels = 0u;
        bool is_there = picture_texture(m, id, &texels) != nil;
        @synchronized(m->pictures) {
            UiPicture *p = m->pictures->all[@(id)];
            if (!p || !p->fades) continue;
            if (!is_there) {
                if (p->empty_ns == 0 || p->empty_frame + 1 < m->pictures->frame) p->empty_ns = now;
                p->empty_frame = m->pictures->frame;
                continue;
            }
            // One that came while its place was out of sight is there at once.
            bool was_empty = p->empty_ns != 0 && p->empty_frame + 1 >= m->pictures->frame;
            if (was_empty && now - p->empty_ns >= PICTURE_MOMENT_NS) p->fade_ns = now;
            p->empty_ns = 0;
            if (p->fade_ns == 0) continue;
            float shown = picture_opacity(now - p->fade_ns);
            images[i].tint *= (_Float16)shown;
            if (shown >= 1.0f) p->fade_ns = 0;
            else again = true;
        }
    }
    if (again) picture_tell(m, m->pictures, PICTURE_STEP_NS);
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
