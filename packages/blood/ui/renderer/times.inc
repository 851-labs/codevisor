// How long the GPU drew each frame, by its own clock and without waiting for it. Included by renderer.c.

static void on_time(WGPUMapAsyncStatus status, WGPUStringView message, void *time_of, void *unused) {
    (void)message; (void)unused;
    GpuTime *time = time_of;
    time->state = status == WGPUMapAsyncStatus_Success ? TIME_HERE : TIME_FREE;
}

static WGPUBuffer time_buffer(Gpu *g, WGPUBufferUsage usage) {
    WGPUBufferDescriptor desc = WGPU_BUFFER_DESCRIPTOR_INIT;
    desc.usage = usage;
    desc.size = 2u * sizeof(uint64_t);
    return wgpuDeviceCreateBuffer(g->device, &desc);
}

static void close_times(UiRenderer *r) {
    GpuTimes *t = &r->times;
    for (uint32_t i = 0; i < TIME_FRAMES; i++) if (t->time[i].buffer) wgpuBufferRelease(t->time[i].buffer);
    if (t->resolved) wgpuBufferRelease(t->resolved);
    if (t->clock) wgpuQuerySetRelease(t->clock);
    *t = (GpuTimes){ 0 };
}

void ui_renderer_time(UiRenderer *r, bool on) {
    if (!r || on == (r->times.clock != NULL) || r->gpu->lost || !r->gpu->has_clock) return;
    if (!on) {
        // The answers go to what is released here, so wait for them.
        wgpuDevicePoll(r->gpu->device, true, NULL);
        close_times(r);
        return;
    }
    GpuTimes *t = &r->times;
    WGPUQuerySetDescriptor desc = WGPU_QUERY_SET_DESCRIPTOR_INIT;
    desc.type = WGPUQueryType_Timestamp;
    desc.count = 2u;
    t->clock = wgpuDeviceCreateQuerySet(r->gpu->device, &desc);
    t->resolved = time_buffer(r->gpu, WGPUBufferUsage_QueryResolve | WGPUBufferUsage_CopySrc);
    bool ok = t->clock && t->resolved;
    for (uint32_t i = 0; ok && i < TIME_FRAMES; i++) ok = (t->time[i].buffer = time_buffer(r->gpu, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead)) != NULL;
    if (!ok) close_times(r);
}

// Finds a place for the time of the frame that starts now. Without one, nobody asked for the last few.
static void start_times(UiRenderer *r) {
    GpuTimes *t = &r->times;
    t->now = NULL;
    for (uint32_t i = 0; t->clock && !t->now && i < TIME_FRAMES; i++) if (t->time[i].state == TIME_FREE) t->now = &t->time[i];
    t->passes = 0u;
}

// The first pass of a frame writes down when it began, and each when it ended, so that the last one's time stays.
static const WGPUPassTimestampWrites *time_pass(UiRenderer *r, WGPUPassTimestampWrites *out) {
    GpuTimes *t = &r->times;
    if (!t->now) return NULL;
    *out = (WGPUPassTimestampWrites)WGPU_PASS_TIMESTAMP_WRITES_INIT;
    out->querySet = t->clock;
    if (!t->passes++) out->beginningOfPassWriteIndex = 0u;
    out->endOfPassWriteIndex = 1u;
    return out;
}

static void copy_times(UiRenderer *r, WGPUCommandEncoder enc) {
    GpuTimes *t = &r->times;
    if (!t->now || !t->passes) return;
    wgpuCommandEncoderResolveQuerySet(enc, t->clock, 0u, 2u, t->resolved, 0u);
    wgpuCommandEncoderCopyBufferToBuffer(enc, t->resolved, 0u, t->now->buffer, 0u, 2u * sizeof(uint64_t));
}

// After the frame was submitted.
static void read_times(UiRenderer *r) {
    GpuTimes *t = &r->times;
    if (!t->now || !t->passes) return;
    t->now->state = TIME_COMES;
    t->now->frame = r->submitted;
    r->cost.timed = true;
    WGPUBufferMapCallbackInfo done = WGPU_BUFFER_MAP_CALLBACK_INFO_INIT;
    done.mode = WGPUCallbackMode_AllowSpontaneous;
    done.callback = on_time;
    done.userdata1 = t->now;
    wgpuBufferMapAsync(t->now->buffer, WGPUMapMode_Read, 0u, 2u * sizeof(uint64_t), done);
    t->now = NULL;
}

bool ui_renderer_timed(UiRenderer *r, uint64_t *frame, uint64_t *gpu_ns) {
    if (!r || !r->times.clock || r->gpu->lost) return false;
    GpuTime *first = NULL;
    for (uint32_t i = 0; i < TIME_FRAMES; i++) {
        GpuTime *at = &r->times.time[i];
        if (at->state == TIME_HERE && (!first || at->frame < first->frame)) first = at;
    }
    if (!first) return false;
    const uint64_t *ticks = wgpuBufferGetConstMappedRange(first->buffer, 0u, 2u * sizeof(uint64_t));
    *frame = first->frame;
    *gpu_ns = ticks && ticks[1] > ticks[0] ? (uint64_t)((double)(ticks[1] - ticks[0]) * (double)wgpuQueueGetTimestampPeriod(r->gpu->queue)) : 0u;
    wgpuBufferUnmap(first->buffer);
    first->state = TIME_FREE;
    return true;
}
