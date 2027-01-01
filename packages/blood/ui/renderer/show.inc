// The window's side: from the finished frame to the screen. Included by renderer.c.

static bool has_mode(const WGPUPresentMode *modes, size_t n, WGPUPresentMode mode) {
    for (size_t i = 0; i < n; i++) if (modes[i] == mode) return true;
    return false;
}

static bool has_alpha(const WGPUCompositeAlphaMode *modes, size_t n, WGPUCompositeAlphaMode mode) {
    for (size_t i = 0; i < n; i++) if (modes[i] == mode) return true;
    return false;
}

// Finds out how the window can be shown on.
static bool open_surface(UiRenderer *r, UiSurfaceKind kind) {
    WGPUSurfaceCapabilities caps = WGPU_SURFACE_CAPABILITIES_INIT;
    if (wgpuSurfaceGetCapabilities(r->surface, r->gpu->adapter, &caps) != WGPUStatus_Success) return false;
    // Colors are encoded already, so not one of the formats that would do it again.
    static const WGPUTextureFormat formats[] = { WGPUTextureFormat_BGRA8Unorm, WGPUTextureFormat_RGBA8Unorm, WGPUTextureFormat_RGB10A2Unorm };
    for (uint32_t k = 0; k < 3u && !r->surface_format; k++) {
        for (size_t i = 0; i < caps.formatCount; i++) if (caps.formats[i] == formats[k]) r->surface_format = formats[k];
    }
    // On Linux the window waits until the screen can show a frame. Waiting here as well would make it late.
    const bool paced = (kind == UI_WAYLAND || kind == UI_X11) && has_mode(caps.presentModes, caps.presentModeCount, WGPUPresentMode_Mailbox);
    r->present_mode = paced ? WGPUPresentMode_Mailbox : WGPUPresentMode_Fifo;
    r->solid_alpha = has_alpha(caps.alphaModes, caps.alphaModeCount, WGPUCompositeAlphaMode_Opaque) ? WGPUCompositeAlphaMode_Opaque : WGPUCompositeAlphaMode_Auto;
    r->clear_alpha = has_alpha(caps.alphaModes, caps.alphaModeCount, WGPUCompositeAlphaMode_Premultiplied) ? WGPUCompositeAlphaMode_Premultiplied
        : has_alpha(caps.alphaModes, caps.alphaModeCount, WGPUCompositeAlphaMode_Inherit) ? WGPUCompositeAlphaMode_Inherit : r->solid_alpha;
    // Without a GPU reading a texture is what costs most, and copying all of it is ten times as fast as drawing it.
    // configure() finds out whether the system lets us: wgpu mistakes that for copying from it in what it says here.
    r->copies = r->gpu->info.kind == UI_GPU_SOFTWARE && r->surface_format == TARGET_FORMAT;
    wgpuSurfaceCapabilitiesFreeMembers(caps);
    if (!r->surface_format) fprintf(stderr, "ui renderer: the window has no format that fits\n");
    return r->surface_format != WGPUTextureFormat_Undefined;
}

static bool configure(UiRenderer *r, WGPUCompositeAlphaMode alpha) {
    WGPUSurfaceConfigurationExtras extras = { .chain = { .sType = (WGPUSType)WGPUSType_SurfaceConfigurationExtras }, .desiredMaximumFrameLatency = 1u };
    WGPUSurfaceConfiguration desc = WGPU_SURFACE_CONFIGURATION_INIT;
    desc.nextInChain = &extras.chain;
    desc.device = r->gpu->device;
    desc.format = r->surface_format;
    desc.width = r->extent.width_px + 2u * r->extent.margin_px;
    desc.height = r->extent.height_px + 2u * r->extent.margin_px;
    desc.alphaMode = alpha;
    desc.presentMode = r->present_mode;
    if (r->copies) {
        desc.usage |= WGPUTextureUsage_CopyDst;
        wgpuDevicePushErrorScope(desc.device, WGPUErrorFilter_Validation);
        wgpuSurfaceConfigure(r->surface, &desc);
        r->copies = scope_was_good(r->gpu);
        desc.usage &= ~WGPUTextureUsage_CopyDst;
    }
    if (!r->copies) wgpuSurfaceConfigure(r->surface, &desc);
    r->alpha = alpha;
    r->configured = !r->gpu->failed;
    return r->configured;
}

static WGPUTexture next_texture(UiRenderer *r, WGPUCompositeAlphaMode alpha) {
    // A window that was just resized can be out of date once more.
    for (uint32_t tries = 0; tries < 3u; tries++) {
        if ((!r->configured || r->alpha != alpha) && !configure(r, alpha)) return NULL;
        WGPUSurfaceTexture next = WGPU_SURFACE_TEXTURE_INIT;
        wgpuSurfaceGetCurrentTexture(r->surface, &next);
        switch (next.status) {
        case WGPUSurfaceGetCurrentTextureStatus_SuccessOptimal: return next.texture;
        case WGPUSurfaceGetCurrentTextureStatus_SuccessSuboptimal:
            // It can be shown, and the frame after it gets a new one.
            r->configured = false;
            return next.texture;
        case WGPUSurfaceGetCurrentTextureStatus_Outdated:
        case WGPUSurfaceGetCurrentTextureStatus_Lost:
            if (next.texture) wgpuTextureRelease(next.texture);
            r->configured = false;
            break;
        default:
            if (next.texture) wgpuTextureRelease(next.texture);
            return NULL;
        }
    }
    return NULL;
}

// Only the edge of a window has corners, light and a shadow. The rest is as it was drawn.
static void show_copied(Frame *f, WGPUTexture shown, WGPUTextureView view, const DrawData *data) {
    UiRenderer *r = f->r;
    const uint32_t margin = r->extent.margin_px, w = r->target.w, h = r->target.h;
    const bool bare = !(data->look[0] > 0.0f) && !margin;
    const uint32_t edge = bare ? 0u : (uint32_t)ceilf(corner_room(data->look[0] * r->extent.scale, 1.0f)) + 3u;
    if (w <= 2u * edge || h <= 2u * edge) {
        fill(f, view, PIPE_SHOW, r->target.view, data, sizeof(*data));
        return;
    }
    const Plain p = { .inside = { margin + edge, margin + edge, w - 2u * edge, h - 2u * edge }, .whole = { 0, 0, w + 2u * margin, h + 2u * margin } };
    WGPURenderPassEncoder e = bare ? NULL : fill_pass(f, view, true, PIPE_SHOW, r->target.view, data, sizeof(*data));
    if (e) {
        Pixels sides[4];
        for (uint32_t k = 0, n = around(&p, sides); k < n; k++) {
            only_in(e, sides[k]);
            draw(r, e, 3, 1, 0);
        }
        end_pass(&e);
    }
    copy_from_target(f, shown, edge, edge, p.inside.x, p.inside.y, p.inside.w, p.inside.h);
}

// Draws the finished frame onto the next picture of the window. The caller presents and releases that.
static WGPUTexture show_frame(Frame *f, const UiFrame *frame, uint64_t *waited) {
    UiRenderer *r = f->r;
    uint64_t start = now_us();
    bool solid = (frame->clear_rgba & 255u) == 255u && !(frame->corner_radius > 0.0f) && !r->extent.margin_px;
    WGPUTexture shown = next_texture(r, solid ? r->solid_alpha : r->clear_alpha);
    *waited = now_us() - start;
    if (!shown) return NULL;
    if (r->gpu->show_format != r->surface_format) {
        drop_pipe(r->gpu, PIPE_SHOW);
        r->gpu->show_format = r->surface_format;
    }
    WGPUTextureView view = wgpuTextureCreateView(shown, NULL);
    DrawData data = { .look = { frame->corner_radius, (float)r->extent.margin_px, frame->shadow, frame->dark_frame ? 1.0f : 0.0f } };
    if (view && r->copies) show_copied(f, shown, view, &data);
    else if (view) fill(f, view, PIPE_SHOW, r->target.view, &data, sizeof(data));
    if (view) wgpuTextureViewRelease(view);
    return shown;
}
