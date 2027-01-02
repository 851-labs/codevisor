// The pipelines: what the shaders are compiled to for this GPU. Included by renderer.c.
//
// A driver that sees them for the first time takes a fifth of a second for the one of glass alone. So on Linux a few
// threads make all of them from the start, in the order in which windows need them, and the first menu is as quick as the
// second. A frame that comes to one earlier waits for it, or makes it by itself. Windows compiles them with the program
// (../windows/shaders), and there a frame makes each when it needs it.

static WGPURenderPipeline make_pipe(Gpu *g, Pipe which) {
    static const struct { const char *vs, *fs; uint8_t layout; bool strip; } parts[PIPE_COUNT] = {
        [PIPE_QUAD]        = { "quad_vs", "quad_fs", 0, false },
        [PIPE_PLAIN]       = { "plain_vs", "plain_fs", 0, false },
        [PIPE_PLAIN_OVER]  = { "plain_vs", "plain_fs", 0, false },
        [PIPE_TRI]         = { "tri_vs", "tri_fs", 0, false },
        [PIPE_GLYPH]       = { "glyph_vs", "glyph_fs", 1, false },
        [PIPE_GLYPH_COLOR] = { "glyph_vs", "color_glyph_fs", 1, false },
        [PIPE_GLYPH_LESS]  = { "glyph_vs", "glyph_fs", 1, false },
        [PIPE_STROKE]      = { "stroke_vs", "stroke_fs", 0, false },
        [PIPE_IMAGE]       = { "image_vs", "image_fs", 1, false },
        [PIPE_BLUR_FIRST]  = { "vs_fullscreen", "fs_blur_first", 2, false },
        [PIPE_BLUR]        = { "vs_fullscreen", "fs_blur", 2, false },
        [PIPE_FINE_BLUR_FIRST] = { "vs_fullscreen", "fs_blur_first", 2, false },
        [PIPE_FINE_BLUR]   = { "vs_fullscreen", "fs_blur", 2, false },
        [PIPE_LOOK]        = { "vs_fullscreen", "fs_look", 2, false },
        [PIPE_GLASS_SINGLE] = { "vs_glass", "fs_glass_single", 2, true },
        [PIPE_GLASS]       = { "vs_glass", "fs_glass", 2, true },
        [PIPE_EDGE]        = { "vs_glass", "fs_edge", 2, true },
        [PIPE_EDGE_LESS]   = { "vs_glass", "fs_edge", 2, true },
        [PIPE_FILM_FIRST]  = { "vs_film", "fs_film_first", 2, true },
        [PIPE_FILM]        = { "vs_fullscreen", "fs_film", 2, false },
        [PIPE_FILM_WIDE]   = { "vs_film", "fs_film_wide", 2, true },
        [PIPE_SHOW]        = { "vs_fullscreen", "fs_show", 2, false },
    };
    WGPUColorTargetState target = WGPU_COLOR_TARGET_STATE_INIT;
    target.format = TARGET_FORMAT;
    target.writeMask = WGPUColorWriteMask_All;
    WGPUBlendState blend;
    memset(&blend, 0, sizeof(blend));
    switch (which) {
    case PIPE_BLUR_FIRST: case PIPE_BLUR: target.format = WGPUTextureFormat_RGB10A2Unorm; break;
    case PIPE_LOOK: target.format = WGPUTextureFormat_RGBA8Unorm; break;
    case PIPE_FINE_BLUR_FIRST: case PIPE_FINE_BLUR:
    case PIPE_FILM_FIRST: case PIPE_FILM: case PIPE_FILM_WIDE: target.format = WGPUTextureFormat_RGBA16Float; break;
    case PIPE_SHOW: target.format = g->show_format; break;
    case PIPE_PLAIN: break;
    default: {
        // Premultiplied source-over with the mask of QuadFOut: glass keeps a part of what is under it.
        bool dual = which == PIPE_QUAD || which == PIPE_GLASS || which == PIPE_GLASS_SINGLE;
        WGPUBlendFactor kept = dual ? WGPUBlendFactor_OneMinusSrc1Alpha : WGPUBlendFactor_OneMinusSrcAlpha;
        blend.color = blend.alpha = (WGPUBlendComponent){ WGPUBlendOperation_Add, WGPUBlendFactor_One, kept };
        if (which == PIPE_GLYPH_LESS) blend.color.dstFactor = WGPUBlendFactor_One;
        if (which == PIPE_GLYPH_LESS || which == PIPE_EDGE_LESS) blend.color.operation = WGPUBlendOperation_ReverseSubtract;
        target.blend = &blend;
    }
    }
    WGPUFragmentState fragment = WGPU_FRAGMENT_STATE_INIT;
    fragment.module = g->shader;
    fragment.entryPoint = text_of(parts[which].fs);
    fragment.targetCount = 1;
    fragment.targets = &target;
    WGPURenderPipelineDescriptor desc = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    desc.layout = g->layouts[parts[which].layout];
    desc.vertex.module = g->shader;
    desc.vertex.entryPoint = text_of(parts[which].vs);
    desc.primitive.topology = parts[which].strip ? WGPUPrimitiveTopology_TriangleStrip : WGPUPrimitiveTopology_TriangleList;
    desc.fragment = &fragment;
    return wgpuDeviceCreateRenderPipeline(g->device, &desc);
}

#ifdef _WIN32
static void start_pipes(Pipes *p) { (void)p; }
static void lock_pipes(Pipes *p) { (void)p; }
static void unlock_pipes(Pipes *p) { (void)p; }
static void wait_for_pipe(Pipes *p) { (void)p; }
static void tell_of_pipe(Pipes *p) { (void)p; }
#else
static void start_pipes(Pipes *p) {
    pthread_mutex_init(&p->lock, NULL);
    pthread_cond_init(&p->made, NULL);
}
static void lock_pipes(Pipes *p) { pthread_mutex_lock(&p->lock); }
static void unlock_pipes(Pipes *p) { pthread_mutex_unlock(&p->lock); }
static void wait_for_pipe(Pipes *p) { pthread_cond_wait(&p->made, &p->lock); }
static void tell_of_pipe(Pipes *p) { pthread_cond_broadcast(&p->made); }
#endif

// Whether it is now for the caller to make this one.
static bool takes_on(Pipes *p, Pipe which) {
    lock_pipes(p);
    bool so = p->slots[which].state == PIPE_UNASKED;
    if (so) p->slots[which].state = PIPE_IN_WORK;
    unlock_pipes(p);
    return so;
}

static void finish_pipe(Gpu *g, Pipe which) {
    WGPURenderPipeline made = make_pipe(g, which);
    lock_pipes(&g->pipes);
    g->pipes.slots[which] = (PipeSlot){ PIPE_MADE, made };
    tell_of_pipe(&g->pipes);
    unlock_pipes(&g->pipes);
}

static WGPURenderPipeline pipe(Gpu *g, Pipe which) {
    Pipes *p = &g->pipes;
    if (takes_on(p, which)) finish_pipe(g, which);
    lock_pipes(p);
    while (p->slots[which].state == PIPE_IN_WORK) wait_for_pipe(p);
    WGPURenderPipeline it = p->slots[which].it;
    unlock_pipes(p);
    return it;
}

static void on_scope(WGPUPopErrorScopeStatus status, WGPUErrorType type, WGPUStringView message, void *out, void *unused) {
    (void)message; (void)unused;
    *(bool *)out = status == WGPUPopErrorScopeStatus_Success && type == WGPUErrorType_NoError;
}

// Ends the error scope that was pushed, and says whether everything in it went well.
static bool scope_was_good(Gpu *g) {
    bool good = false;
    WGPUPopErrorScopeCallbackInfo done = WGPU_POP_ERROR_SCOPE_CALLBACK_INFO_INIT;
    done.mode = WGPUCallbackMode_AllowSpontaneous;
    done.callback = on_scope;
    done.userdata1 = &good;
    wgpuDevicePopErrorScope(g->device, done);
    return good;
}

// Some drivers offer all that we ask for, and then can't compile it: OpenGL by NVIDIA has no instances in buffers.
static bool takes_shaders(Gpu *g) {
    if (g->backend == WGPUInstanceBackend_Vulkan || g->backend == WGPUInstanceBackend_DX12) return true;
    wgpuDevicePushErrorScope(g->device, WGPUErrorFilter_Validation);
    (void)pipe(g, PIPE_QUAD);
    return scope_was_good(g);
}

// Only for one that nobody makes ahead.
static void drop_pipe(Gpu *g, Pipe which) {
    PipeSlot *slot = &g->pipes.slots[which];
    if (slot->it) wgpuRenderPipelineRelease(slot->it);
    *slot = (PipeSlot){ PIPE_UNASKED, NULL };
}

#ifdef _WIN32
static void make_pipes_ahead(Gpu *g) { (void)g; }
static void stop_makers(Gpu *g) { (void)g; }
#else
// The eight that every window has come first. Without a GPU each takes megabytes, and the others are made when a frame
// needs them. PIPE_SHOW isn't here, because a window has to say first which format it takes.
static const Pipe ahead[] = {
    PIPE_GLASS_SINGLE, PIPE_QUAD, PIPE_PLAIN, PIPE_GLYPH, PIPE_GLYPH_LESS, PIPE_LOOK, PIPE_BLUR, PIPE_BLUR_FIRST,
    PIPE_STROKE, PIPE_IMAGE, PIPE_GLYPH_COLOR, PIPE_PLAIN_OVER, PIPE_GLASS, PIPE_EDGE, PIPE_EDGE_LESS, PIPE_TRI, PIPE_FILM_FIRST, PIPE_FILM, PIPE_FILM_WIDE,
};
#define AHEAD_N (sizeof ahead / sizeof *ahead)
#define AHEAD_IN_SOFTWARE 8u

static void *make_ahead(void *gpu) {
    Gpu *g = gpu;
    const uint32_t n = g->info.kind == UI_GPU_SOFTWARE ? AHEAD_IN_SOFTWARE : AHEAD_N;
    for (uint32_t i = 0; i < n && !g->pipes.enough; i++) {
        if (takes_on(&g->pipes, ahead[i])) finish_pipe(g, ahead[i]);
    }
    // Compilers leave tens of megabytes of free memory behind, which the system only gets back when it is told to.
    if (--g->pipes.at_work == 0) malloc_trim(0);
    return NULL;
}

static void stop_makers(Gpu *g) {
    Pipes *p = &g->pipes;
    p->enough = true;
    while (p->maker_n) pthread_join(p->makers[--p->maker_n], NULL);
}

// The driver takes itself apart when the program ends, and nobody may be in it then.
static void stop_at_exit(void) { if (the_gpu) stop_makers(the_gpu); }

static void make_pipes_ahead(Gpu *g) {
    Pipes *p = &g->pipes;
    // With OpenGL only one thread at a time can talk to the driver.
    if (g->backend != WGPUInstanceBackend_Vulkan) return;
    static bool asked;
    if (!asked) asked = atexit(stop_at_exit) == 0;
    if (!asked) return;
    p->at_work = PIPE_MAKERS;
    while (p->maker_n < PIPE_MAKERS && pthread_create(&p->makers[p->maker_n], NULL, make_ahead, g) == 0) p->maker_n++;
    p->at_work -= PIPE_MAKERS - p->maker_n;
}
#endif

static void drop_pipes(Gpu *g) {
    stop_makers(g);
    for (Pipe which = 0; which < PIPE_COUNT; which++) drop_pipe(g, which);
}
