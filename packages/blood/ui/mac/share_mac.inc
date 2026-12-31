// Frames for a window of another process. Included by metal_mac.m.
//
// An app in a pane has no layer. It draws into a surface that the GPU can read from both processes, says when the
// picture is finished, and draws the next into another one until the window has let go of this.

enum { SHARED_SURFACES = 4 };

typedef struct SharedSurface {
    IOSurfaceRef surface;
    id<MTLTexture> tex;
    bool lent;  // The window has yet to say that it took it.
} SharedSurface;

struct UiShare {
    SharedSurface all[SHARED_SURFACES];
    UiSharedFrameFn fn;
    void *ctx;
    uint64_t frames;
};

bool ui_metal_share_frames(UiMetal *m, UiSharedFrameFn fn, void *ctx) {
    if (!m || m->layer || m->share || !fn) return false;
    m->share = calloc(1, sizeof *m->share);
    if (!m->share) return false;
    m->share->fn = fn;
    m->share->ctx = ctx;
    m->headless = false;
    return true;
}

static void shared_drop(SharedSurface *s) {
    s->tex = nil;
    if (s->surface) CFRelease(s->surface);
    s->surface = NULL;
}

static void share_destroy(UiMetal *m) {
    if (!m->share) return;
    for (uint32_t i = 0; i < SHARED_SURFACES; i++) shared_drop(&m->share->all[i]);
    free(m->share);
    m->share = NULL;
}

void ui_metal_share_took(UiMetal *m, uint32_t ix) {
    if (m && m->share && ix < SHARED_SURFACES) m->share->all[ix].lent = false;
}

// Whether the window or its GPU still reads it.
static bool shared_is_taken(const SharedSurface *s) { return s->lent || (s->surface && IOSurfaceIsInUse(s->surface)); }

static bool shared_make(UiMetal *m, SharedSurface *s, uint32_t w, uint32_t h, bool wide) {
    size_t texel = wide ? 8u : 4u;
    s->surface = IOSurfaceCreate((__bridge CFDictionaryRef)@{
        (id)kIOSurfaceWidth: @(w), (id)kIOSurfaceHeight: @(h), (id)kIOSurfaceBytesPerElement: @(texel),
        (id)kIOSurfaceBytesPerRow: @(IOSurfaceAlignProperty(kIOSurfaceBytesPerRow, (size_t)w * texel)),
        (id)kIOSurfacePixelFormat: @((uint32_t)(wide ? kCVPixelFormatType_64RGBAHalf : kCVPixelFormatType_32BGRA)),
    });
    if (!s->surface) return false;
    MTLTextureDescriptor *td = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:wide ? UI_WIDE_FORMAT : UI_TARGET_FORMAT width:w height:h mipmapped:NO];
    td.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
    td.storageMode = cpu_tex_storage_mode(m->device);
    s->tex = [m->device newTextureWithDescriptor:td iosurface:s->surface plane:0];
    if (!s->tex) shared_drop(s);
    return s->tex != nil;
}

// A surface that nobody looks at, in the size and format of the frame. Gives none while the window is behind. There are only as
// many as were needed at once, and none of another size.
static id<MTLTexture> share_next(UiMetal *m, bool wide, uint32_t *ix_out) {
    MTLPixelFormat format = wide ? UI_WIDE_FORMAT : UI_TARGET_FORMAT;
    uint32_t w, h;
    offscreen_target_dims(m, &w, &h);
    if (w == 0u || h == 0u) return nil;
    uint32_t empty = SHARED_SURFACES;
    for (uint32_t ix = 0; ix < SHARED_SURFACES; ix++) {
        SharedSurface *s = &m->share->all[ix];
        if (s->lent) continue;
        if (s->tex && s->tex.width == w && s->tex.height == h && s->tex.pixelFormat == format) {
            if (IOSurfaceIsInUse(s->surface)) continue;
            *ix_out = ix;
            return s->tex;
        }
        // The window keeps the one that it shows.
        shared_drop(s);
        if (empty == SHARED_SURFACES) empty = ix;
    }
    if (empty == SHARED_SURFACES || !shared_make(m, &m->share->all[empty], w, h, wide)) return nil;
    *ix_out = empty;
    return m->share->all[empty].tex;
}

// Lets go of the surfaces that nobody looks at, but for `spare` of them.
static void share_rest(UiMetal *m, uint32_t spare) {
    for (uint32_t ix = 0; ix < SHARED_SURFACES; ix++) {
        SharedSurface *s = &m->share->all[ix];
        if (!s->surface || shared_is_taken(s)) continue;
        if (spare > 0u) spare--;
        else shared_drop(s);
    }
}

// Lends the surface to the window once the GPU has finished it. Goes before `commit`.
static void share_present(UiMetal *m, id<MTLCommandBuffer> cb, uint32_t ix) {
    SharedSurface *s = &m->share->all[ix];
    s->lent = true;
    UiSharedFrameFn fn = m->share->fn;
    void *ctx = m->share->ctx;
    uint64_t nth = ++m->share->frames;
    // The app may go before the GPU is done, and the block keeps the surface until then.
    id surface = (__bridge id)s->surface;
    [cb addCompletedHandler:^(id<MTLCommandBuffer> done) {
        fn(ctx, ix, nth, done.status == MTLCommandBufferStatusCompleted ? (__bridge void *)surface : NULL);
    }];
}

// ---- The window's end

// Shows a finished picture in an external slot from the next frame on. The frame on screen stays good to draw again.
bool ui_metal_show_surface(UiMetal *m, uint32_t slot, void *surface) {
    if (!m) return false;
    // The app makes the surface, so any row may be too short and any size wrong. Metal ends the process over some.
    IOSurfaceRef picture = (IOSurfaceRef)surface;
    size_t w = IOSurfaceGetWidth(picture), h = IOSurfaceGetHeight(picture), row = IOSurfaceGetBytesPerRow(picture);
    OSType format = IOSurfaceGetPixelFormat(picture);
    size_t texel = format == kCVPixelFormatType_64RGBAHalf ? 8u : 4u;
    if ((texel == 4u && format != kCVPixelFormatType_32BGRA) || IOSurfaceGetPlaneCount(picture) != 0u
        || w == 0u || h == 0u || w > 16384u || h > 16384u || IOSurfaceGetBytesPerElement(picture) != texel
        || IOSurfaceGetElementWidth(picture) != 1u || IOSurfaceGetElementHeight(picture) != 1u
        || row < w * texel || row > 1u << 20 || row != IOSurfaceAlignProperty(kIOSurfaceBytesPerRow, row)
        || IOSurfaceGetAllocSize(picture) < row * h) return false;
    bool valid = m->last_frame.valid;
    bool ok = ui_metal_set_external(m, slot, ExternalSource_Surface, surface, UI_EXT_PREMULTIPLIED);
    m->last_frame.valid = valid;
    return ok;
}

// Whether the last frame can be drawn again. After a new size, for one, only the app can.
bool ui_metal_can_draw_again(const UiMetal *m) { return m && m->last_frame.valid && !m->headless; }

// The same frame with what the slots have now, without asking the app. False when there is none or the display is behind.
bool ui_metal_draw_again(UiMetal *m) {
    if (!m || !m->last_frame.valid || m->headless) return false;
    if (dispatch_semaphore_wait(m->inflight, DISPATCH_TIME_NOW) != 0) return false;
    return replay_frame(m);
}
