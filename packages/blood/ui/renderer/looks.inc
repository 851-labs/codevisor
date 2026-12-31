// What watched glass lies over, read back from the GPU without waiting for it. Included by renderer.c.

static void on_look(WGPUMapAsyncStatus status, WGPUStringView message, void *looks_of, void *glass_of) {
    (void)message;
    GlassLooks *looks = looks_of;
    Glass *glass = glass_of;
    looks->state = status == WGPUMapAsyncStatus_Success ? LOOK_HERE : LOOK_FREE;
    glass->reading--;
}

static void judge(Glass *glass, const GlassWatches *w, const uint8_t *bright) {
    for (uint32_t i = 0; i < w->n; i++) {
        float sum = 0.0f, n = 0.0f;
        uint32_t first = i;
        for (uint32_t k = 0; k < w->n; k++) {
            if (k != i && (!w->group[i] || w->group[k] != w->group[i])) continue;
            first = min_u32(first, k);
            sum += (float)bright[w->slot[k] * 4u] / 255.0f;
            n += 1.0f;
        }
        // Between the two the glass stays as it is, so it doesn't flicker while a page scrolls under it.
        GlassLook look = sum / n < (w->dark[first] ? GLASS_BRIGHT : GLASS_DIM) ? GLASS_DARK : GLASS_LIGHT;
        glass->turned[w->slot[i]] = w->known[i] == look ? GLASS_UNKNOWN : look;
    }
}

// Takes all answers that are here, the oldest first, so that the newest one counts.
static void take_looks(UiRenderer *r) {
    Glass *g = &r->glass;
    for (uint32_t i = 0; i < LOOK_FRAMES; i++) {
        GlassLooks *looks = &g->looks[(g->look_ix + i) % LOOK_FRAMES];
        if (looks->state != LOOK_HERE) continue;
        const size_t size = (size_t)looks->rows * LOOK_STRIDE;
        const uint8_t *rows = wgpuBufferGetConstMappedRange(looks->buffer, 0, size);
        for (uint32_t k = 0; rows && k < looks->rows; k++) judge(g, &looks->watches[k], rows + k * LOOK_STRIDE);
        wgpuBufferUnmap(looks->buffer);
        looks->state = LOOK_FREE;
    }
}

// Has the GPU write down what this frame measured. A row of 64 pixels is as wide as a row of a copy has to be.
static void copy_looks(UiRenderer *r, WGPUCommandEncoder enc) {
    Glass *g = &r->glass;
    GlassLooks *looks = &g->looks[g->look_ix];
    if (looks->state != LOOK_MEASURED) return;
    if (!looks->buffer) {
        WGPUBufferDescriptor desc = WGPU_BUFFER_DESCRIPTOR_INIT;
        desc.usage = WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead;
        desc.size = LOOK_ROWS * LOOK_STRIDE;
        looks->buffer = wgpuDeviceCreateBuffer(r->gpu->device, &desc);
        if (!looks->buffer) { looks->state = LOOK_FREE; return; }
    }
    WGPUTexelCopyTextureInfo from = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
    from.texture = g->seen.tex;
    WGPUTexelCopyBufferInfo to = { .layout = { .bytesPerRow = LOOK_STRIDE, .rowsPerImage = LOOK_ROWS }, .buffer = looks->buffer };
    WGPUExtent3D size = { GLASS_SEEN, looks->rows, 1 };
    wgpuCommandEncoderCopyTextureToBuffer(enc, &from, &to, &size);
}

static void read_looks(UiRenderer *r) {
    Glass *g = &r->glass;
    GlassLooks *looks = &g->looks[g->look_ix];
    if (looks->state != LOOK_MEASURED) return;
    looks->state = LOOK_COMES;
    g->reading++;
    WGPUBufferMapCallbackInfo done = WGPU_BUFFER_MAP_CALLBACK_INFO_INIT;
    done.mode = WGPUCallbackMode_AllowSpontaneous;
    done.callback = on_look;
    done.userdata1 = looks;
    done.userdata2 = g;
    wgpuBufferMapAsync(looks->buffer, WGPUMapMode_Read, 0, (size_t)looks->rows * LOOK_STRIDE, done);
    g->look_ix = (g->look_ix + 1u) % LOOK_FRAMES;
}

uint32_t ui_renderer_glass(UiRenderer *r, UiGlassTurn *turns, uint32_t capacity) {
    if (!r || !turns) return 0;
    if (r->glass.reading && !r->gpu->lost) wgpuDevicePoll(r->gpu->device, false, NULL);
    take_looks(r);
    uint32_t n = 0u;
    for (uint32_t slot = 0; slot < GLASS_SEEN && n < capacity; slot++) {
        GlassLook look = r->glass.turned[slot];
        if (look == GLASS_UNKNOWN) continue;
        r->glass.turned[slot] = GLASS_UNKNOWN;
        turns[n++] = (UiGlassTurn){ slot, look == GLASS_DARK };
    }
    return n;
}
