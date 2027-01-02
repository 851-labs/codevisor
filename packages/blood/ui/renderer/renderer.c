// The renderer of Linux and Windows: ../ui_renderer.h with wgpu. ../../docs/RENDERER.md says how it is used and why it
// is wgpu. What it draws is what ../mac/metal_mac.m draws, from the same instances and in the same order.
//
// A frame goes to a texture of our own first and from there to the window. So glass can read it, a picture of the last
// frame can be taken at any time, and the window is free to have whatever format and corners it wants.
//
// All windows share one device (Gpu). Everything runs on the thread of the window, and on Linux pipes.inc has some of its own.
#define _GNU_SOURCE
#define _CRT_SECURE_NO_WARNINGS // Microsoft's names for getenv and fopen exist nowhere else.
#include "../ui_renderer.h"
#include "../ui_clips.h"
#include "shaders_wgsl.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <webgpu/webgpu.h>
#include <webgpu/wgpu.h>

#define TARGET_FORMAT WGPUTextureFormat_BGRA8Unorm
#define QUAD_FROST 16u
#define QUAD_LIQUID 6u
#define MAX_GLASS 64u
// Watched pieces have the numbers below this one (MAX_WATCHES in motion/book.blood).
#define GLASS_SEEN 64u
#define FILMS 16u
#define MAX_GLYPHS (1u << 18)

#include "pipes_types.inc"
#include "changes_types.inc"

typedef struct {
    WGPUInstance        instance;
    WGPUAdapter         adapter;
    WGPUInstanceBackend backend;
    WGPUDevice          device;
    WGPUQueue           queue;
    WGPUShaderModule    shader;
    // The frame with its clips, the instances of one kind, the textures, and what one draw needs beside them.
    WGPUBindGroupLayout groups[4];
    // With the first two of these, the first three, and all.
    WGPUPipelineLayout  layouts[3];
    Pipes               pipes;
    WGPUTextureFormat   show_format; // of PIPE_SHOW
    WGPUSampler         linear, nearest;
    WGPUTexture         blank;
    WGPUTextureView     blank_view;
    uint32_t            max_size;
    UiGpuInfo           info;
    uint32_t            vendor;
    // wgpu tells of an error while the call that made it still runs. What was recorded then can't be submitted.
    _Atomic bool        failed;
    _Atomic bool        lost;
    bool                has_clock; // It can say how long it drew.
    uint32_t            users;
} Gpu;

typedef struct {
    WGPUTexture       tex;
    WGPUTextureView   view;
    uint32_t          w, h;
    WGPUTextureFormat format;
} Texture;

typedef struct {
    WGPUBuffer    buffer;
    WGPUBindGroup group;
    void         *items;
    TileBox      *at; // Where each of them is drawn.
    uint32_t      capacity;
    uint32_t      stride;
} Instances;

typedef struct {
    uint64_t      key; // 0 is free
    Texture       texture;
    WGPUBindGroup group;
    uint64_t      version;
} ImageSlot;

// The layouts of Frame, Draw and Watches in shaders.wgsl.inc.
typedef struct { float viewport[2], scale; uint32_t frame_ix; float target_px[2], proj_px[2]; } FrameData;
typedef struct { float to[4], from[4]; } FilmBox;
typedef struct {
    float    box[4], place[4], under_place[4], look[4];
    uint32_t count[4], ix[16];
    FilmBox  films[FILMS];
} DrawData;
typedef struct { float size[4], box[GLASS_SEEN][4]; } WatchData;
// A multiple of 256, which is as fine as an offset can be on every GPU.
#define DRAW_STRIDE 1280u
_Static_assert(sizeof(DrawData) <= DRAW_STRIDE && sizeof(WatchData) <= DRAW_STRIDE, "a draw fits its place");

#include "glass_types.inc"

// How many frames can wait until somebody asks for their time.
#define TIME_FRAMES 8u
typedef struct {
    enum { TIME_FREE, TIME_COMES, TIME_HERE } state;
    uint64_t   frame;
    WGPUBuffer buffer;
} GpuTime;
// All of it is there while somebody wants to know.
typedef struct {
    WGPUQuerySet clock;
    WGPUBuffer   resolved;
    GpuTime      time[TIME_FRAMES];
    GpuTime     *now; // Of the frame that is being recorded.
    uint32_t     passes;
} GpuTimes;

typedef struct { WGPUTextureView views[4]; WGPUBindGroup group; } TextureGroup;
#define TEXTURE_GROUPS 48u

struct UiRenderer {
    Gpu                   *gpu;
    WGPUSurface            surface;
    WGPUTextureFormat      surface_format;
    WGPUCompositeAlphaMode solid_alpha, clear_alpha, alpha;
    WGPUPresentMode        present_mode;
    bool                   configured;
    bool                   copies; // It shows a frame by copying it.
    UiExtent               extent;
    float                  width, height; // in points
    bool                   is_clear; // The desktop can show through this frame.
    Texture                target;
    Tiles                  tiles;
    Texture                page;      // The last frame without its menus, for a computer without a GPU.
    uint32_t               page_cuts, last_cuts; // How many cuts the page has, and the whole frame.
    ClipNote              *clip_notes;
    uint32_t               clip_note_cap;
    Instances              quads, tris, glyphs, strokes, images, clips;
    WGPUBuffer             frame_buffer;
    WGPUBindGroup          frame_group;
    WGPUBuffer             draw_buffer;
    WGPUBindGroup          draw_group;
    uint8_t               *draws;
    uint32_t               draw_n, draw_cap;
    Texture                atlas, color_atlas;
    // Counts how often an atlas was drawn from its start again: the same place then has another glyph.
    uint64_t               atlas_version;
    ImageSlot             *slots;
    uint32_t               slot_n, slot_cap;
    uint64_t               versions;
    TextureGroup           texture_groups[TEXTURE_GROUPS];
    uint32_t               texture_group_n;
    Glass                  glass;
    GpuTimes               times;
    UiFrameCost            cost; // Of the last frame.
    uint32_t               frame_ix;
    uint64_t               submitted, done;
};

static Gpu *the_gpu;

#if defined(__linux__) || defined(_WIN32)
uint32_t ui_renderer_vendor(void) {
    if (!the_gpu) return 0;
    return the_gpu->info.kind == UI_GPU_SOFTWARE ? UINT32_MAX : the_gpu->vendor;
}
#endif

static WGPUStringView text_of(const char *s) { return (WGPUStringView){ s, strlen(s) }; }
static uint32_t max_u32(uint32_t a, uint32_t b) { return a > b ? a : b; }
static uint32_t min_u32(uint32_t a, uint32_t b) { return a < b ? a : b; }

static uint64_t now_us(void) {
    struct timespec t;
    timespec_get(&t, TIME_UTC);
    return (uint64_t)t.tv_sec * 1000000u + (uint64_t)t.tv_nsec / 1000u;
}

// ---------------------------------------------------------------------------------------------------------- The device

static void on_error(WGPUDevice const *device, WGPUErrorType type, WGPUStringView message, void *gpu, void *unused) {
    (void)device; (void)unused;
    Gpu *g = gpu;
    g->failed = true;
    fprintf(stderr, "ui renderer: error %d: %.*s\n", (int)type, (int)message.length, message.data ? message.data : "");
}

static void on_lost(WGPUDevice const *device, WGPUDeviceLostReason reason, WGPUStringView message, void *gpu, void *unused) {
    (void)device; (void)unused;
    Gpu *g = gpu;
    if (reason == WGPUDeviceLostReason_Destroyed) return;
    g->lost = true;
    fprintf(stderr, "ui renderer: the GPU is gone: %.*s\n", (int)message.length, message.data ? message.data : "");
}

static void on_device(WGPURequestDeviceStatus status, WGPUDevice device, WGPUStringView message, void *out, void *unused) {
    (void)unused;
    if (status != WGPURequestDeviceStatus_Success) fprintf(stderr, "ui renderer: no device: %.*s\n", (int)message.length, message.data ? message.data : "");
    *(WGPUDevice *)out = device;
}

static UiGpuKind kind_of(WGPUAdapterType type) {
    switch (type) {
    case WGPUAdapterType_DiscreteGPU: return UI_GPU_DISCRETE;
    case WGPUAdapterType_CPU: return UI_GPU_SOFTWARE;
    default: return UI_GPU_INTEGRATED;
    }
}

// A window asks little of a GPU, so the one that takes less power comes first and software last. UI_GPU=software takes
// that one, for tests, and UI_GPU=opengl does without Vulkan.
enum { RANK_LITTLE_POWER, RANK_MUCH_POWER, RANK_SOFTWARE, RANK_NONE };
static int rank_of(UiGpuKind kind, const char *wish) {
    if (wish && strcmp(wish, "software") == 0) return kind == UI_GPU_SOFTWARE ? RANK_LITTLE_POWER : RANK_NONE;
    switch (kind) {
    case UI_GPU_INTEGRATED: return RANK_LITTLE_POWER;
    case UI_GPU_DISCRETE: return RANK_MUCH_POWER;
    default: return RANK_SOFTWARE;
    }
}

static void copy_text(char *out, size_t cap, WGPUStringView text) {
    size_t n = text.data ? (text.length == WGPU_STRLEN ? strlen(text.data) : text.length) : 0;
    if (n >= cap) n = cap - 1;
    if (n) memcpy(out, text.data, n);
    out[n] = 0;
}

static const char *backend_name(WGPUBackendType type) {
    switch (type) {
    case WGPUBackendType_Vulkan: return "Vulkan";
    case WGPUBackendType_D3D12: return "Direct3D 12";
    case WGPUBackendType_OpenGL:
    case WGPUBackendType_OpenGLES: return "OpenGL";
    default: return "wgpu";
    }
}

static WGPUSurface make_surface(const Gpu *g, const UiSurface *surface) {
    WGPUSurfaceDescriptor desc = WGPU_SURFACE_DESCRIPTOR_INIT;
    WGPUSurfaceSourceWindowsHWND win = WGPU_SURFACE_SOURCE_WINDOWS_HWND_INIT;
    WGPUSurfaceSourceSwapChainPanel panel = { .chain = { .sType = (WGPUSType)WGPUSType_SurfaceSourceSwapChainPanel } };
    WGPUSurfaceSourceWaylandSurface wayland = WGPU_SURFACE_SOURCE_WAYLAND_SURFACE_INIT;
    WGPUSurfaceSourceXlibWindow x11 = WGPU_SURFACE_SOURCE_XLIB_WINDOW_INIT;
    switch (surface->kind) {
    case UI_WIN32:
        if (surface->win32.panel) {
            if (g->backend != WGPUInstanceBackend_DX12) return NULL;
            panel.panelNative = surface->win32.panel;
            desc.nextInChain = &panel.chain;
            break;
        }
        win.hinstance = surface->win32.instance;
        win.hwnd = surface->win32.hwnd;
        desc.nextInChain = &win.chain;
        break;
    case UI_WAYLAND:
        wayland.display = surface->wayland.display;
        wayland.surface = surface->wayland.surface;
        desc.nextInChain = &wayland.chain;
        break;
    case UI_X11:
        x11.display = surface->x11.display;
        x11.window = surface->x11.window;
        desc.nextInChain = &x11.chain;
        break;
    default: return NULL;
    }
    return wgpuInstanceCreateSurface(g->instance, &desc);
}

static bool can_show(WGPUAdapter adapter, WGPUSurface surface) {
    if (!surface) return false;
    WGPUSurfaceCapabilities caps = WGPU_SURFACE_CAPABILITIES_INIT;
    if (wgpuSurfaceGetCapabilities(surface, adapter, &caps) != WGPUStatus_Success) return false;
    bool ok = caps.formatCount > 0 && caps.presentModeCount > 0;
    wgpuSurfaceCapabilitiesFreeMembers(caps);
    return ok;
}

#ifdef __linux__
#include "drivers.inc"
#endif

// Finds a GPU on one backend that can show the window and is no worse than `worst`. Leaves its instance and adapter in `g`.
static bool find_adapter(Gpu *g, WGPUInstanceBackend backend, int worst, const char *wish, const UiSurface *window, WGPUSurface *surface) {
#ifdef __linux__
    if (backend == WGPUInstanceBackend_GL && !opengl_opens(window)) return false;
#endif
    WGPUInstanceExtras extras = { .chain = { .sType = (WGPUSType)WGPUSType_InstanceExtras }, .backends = backend };
#ifdef _WIN32
    // The baked stages are FXC bytecode. Auto would silently switch to DXC
    // when the Windows SDK puts dxcompiler.dll on the builder's PATH.
    if (backend == WGPUInstanceBackend_DX12) extras.dx12ShaderCompiler = WGPUDx12Compiler_Fxc;
#endif
    // OpenGL has to know the connection before it can show anything there.
    if (window && window->kind == UI_WAYLAND) {
        extras.displayHandle.type = WGPUNativeDisplayHandleType_Wayland;
        extras.displayHandle.data.wayland.display = window->wayland.display;
    } else if (window && window->kind == UI_X11) {
        extras.displayHandle.type = WGPUNativeDisplayHandleType_Xlib;
        extras.displayHandle.data.xlib.display = window->x11.display;
    }
    WGPUInstanceDescriptor desc = WGPU_INSTANCE_DESCRIPTOR_INIT;
    desc.nextInChain = &extras.chain;
    WGPUInstance instance = wgpuCreateInstance(&desc);
    if (!instance) return false;
    g->instance = instance;
    g->backend = backend;
    // To ask how many there are first would open all of them twice. No computer has nearly as many.
    WGPUAdapter found[256];
    WGPUInstanceEnumerateAdapterOptions which = { .backends = backend };
    size_t n = wgpuInstanceEnumerateAdapters(instance, &which, found);
    // Without a driver there is nothing to make a surface with, and wgpu ends the program when it is asked for one.
    if (n && window) *surface = make_surface(g, window);
    int best = worst + 1;
    for (size_t i = 0; i < n; i++) {
        WGPUAdapterInfo info = WGPU_ADAPTER_INFO_INIT;
        wgpuAdapterGetInfo(found[i], &info);
        int rank = rank_of(kind_of(info.adapterType), wish);
        if (rank < best && wgpuAdapterHasFeature(found[i], WGPUFeatureName_DualSourceBlending) && (!window || can_show(found[i], *surface))) {
            best = rank;
            if (g->adapter) wgpuAdapterRelease(g->adapter);
            g->adapter = found[i];
            g->info.kind = kind_of(info.adapterType);
            g->vendor = info.vendorID;
            copy_text(g->info.name, sizeof(g->info.name), info.device);
            copy_text(g->info.backend, sizeof(g->info.backend), text_of(backend_name(info.backendType)));
        } else {
            wgpuAdapterRelease(found[i]);
        }
        wgpuAdapterInfoFreeMembers(info);
    }
    return g->adapter;
}

static bool open_device(Gpu *g) {
    WGPULimits have = WGPU_LIMITS_INIT;
    if (wgpuAdapterGetLimits(g->adapter, &have) != WGPUStatus_Success) return false;
    WGPULimits want = WGPU_LIMITS_INIT;
    g->max_size = min_u32(have.maxTextureDimension2D, 16384u);
    want.maxTextureDimension2D = g->max_size;
#ifdef _WIN32
    // D3D12 reserves the whole descriptor heap up front. The default million
    // bindings cost 64 MB on WARP before the first window has a texture.
    WGPUNativeLimits limits = WGPU_NATIVE_LIMITS_INIT;
    limits.maxNonSamplerBindings = 65536u;
    want.nextInChain = &limits.chain;
#endif
    WGPUFeatureName features[2] = { WGPUFeatureName_DualSourceBlending, WGPUFeatureName_TimestampQuery };
    g->has_clock = wgpuAdapterHasFeature(g->adapter, WGPUFeatureName_TimestampQuery);
    WGPUDeviceDescriptor desc = WGPU_DEVICE_DESCRIPTOR_INIT;
    desc.requiredFeatureCount = g->has_clock ? 2u : 1u;
    desc.requiredFeatures = features;
    desc.requiredLimits = &want;
    desc.deviceLostCallbackInfo.mode = WGPUCallbackMode_AllowSpontaneous;
    desc.deviceLostCallbackInfo.callback = on_lost;
    desc.deviceLostCallbackInfo.userdata1 = g;
    desc.uncapturedErrorCallbackInfo.callback = on_error;
    desc.uncapturedErrorCallbackInfo.userdata1 = g;
    WGPURequestDeviceCallbackInfo done = WGPU_REQUEST_DEVICE_CALLBACK_INFO_INIT;
    done.mode = WGPUCallbackMode_AllowSpontaneous;
    done.callback = on_device;
    done.userdata1 = &g->device;
    // wgpu-native answers before the call returns.
    wgpuAdapterRequestDevice(g->adapter, &desc, done);
    if (!g->device) return false;
    g->queue = wgpuDeviceGetQueue(g->device);
    return g->queue != NULL;
}

static WGPUBindGroupLayout make_layout(Gpu *g, const WGPUBindGroupLayoutEntry *entries, size_t n) {
    WGPUBindGroupLayoutDescriptor desc = WGPU_BIND_GROUP_LAYOUT_DESCRIPTOR_INIT;
    desc.entryCount = n;
    desc.entries = entries;
    return wgpuDeviceCreateBindGroupLayout(g->device, &desc);
}

static bool make_shared(Gpu *g) {
    WGPUShaderSourceWGSL source = WGPU_SHADER_SOURCE_WGSL_INIT;
    source.code = text_of(ui_shaders_wgsl);
    WGPUShaderModuleDescriptor module = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
    module.nextInChain = &source.chain;
    g->shader = wgpuDeviceCreateShaderModule(g->device, &module);

    const WGPUShaderStage both = WGPUShaderStage_Vertex | WGPUShaderStage_Fragment;
    WGPUBindGroupLayoutEntry frame[2] = {
        { .binding = 0, .visibility = both, .buffer = { .type = WGPUBufferBindingType_Uniform } },
        { .binding = 1, .visibility = WGPUShaderStage_Fragment, .buffer = { .type = WGPUBufferBindingType_ReadOnlyStorage } },
    };
    WGPUBindGroupLayoutEntry instances = { .binding = 0, .visibility = both, .buffer = { .type = WGPUBufferBindingType_ReadOnlyStorage } };
    WGPUBindGroupLayoutEntry textures[6];
    memset(textures, 0, sizeof(textures));
    for (uint32_t i = 0; i < 6; i++) {
        textures[i].binding = i;
        textures[i].visibility = WGPUShaderStage_Fragment;
        if (i < 4) {
            textures[i].texture.sampleType = WGPUTextureSampleType_Float;
            textures[i].texture.viewDimension = WGPUTextureViewDimension_2D;
        } else {
            textures[i].sampler.type = WGPUSamplerBindingType_Filtering;
        }
    }
    WGPUBindGroupLayoutEntry draw = { .binding = 0, .visibility = both, .buffer = { .type = WGPUBufferBindingType_Uniform, .hasDynamicOffset = true } };
    g->groups[0] = make_layout(g, frame, 2);
    g->groups[1] = make_layout(g, &instances, 1);
    g->groups[2] = make_layout(g, textures, 6);
    g->groups[3] = make_layout(g, &draw, 1);
    for (uint32_t i = 0; i < 3; i++) {
        WGPUPipelineLayoutDescriptor desc = WGPU_PIPELINE_LAYOUT_DESCRIPTOR_INIT;
        desc.bindGroupLayoutCount = i + 2;
        desc.bindGroupLayouts = g->groups;
        g->layouts[i] = wgpuDeviceCreatePipelineLayout(g->device, &desc);
    }
    WGPUSamplerDescriptor sampler = WGPU_SAMPLER_DESCRIPTOR_INIT;
    sampler.addressModeU = sampler.addressModeV = WGPUAddressMode_ClampToEdge;
    sampler.magFilter = sampler.minFilter = WGPUFilterMode_Nearest;
    g->nearest = wgpuDeviceCreateSampler(g->device, &sampler);
    sampler.magFilter = sampler.minFilter = WGPUFilterMode_Linear;
    sampler.mipmapFilter = WGPUMipmapFilterMode_Linear;
    g->linear = wgpuDeviceCreateSampler(g->device, &sampler);
    WGPUTextureDescriptor blank = WGPU_TEXTURE_DESCRIPTOR_INIT;
    blank.usage = WGPUTextureUsage_TextureBinding;
    blank.size = (WGPUExtent3D){ 1, 1, 1 };
    blank.format = WGPUTextureFormat_RGBA8Unorm;
    g->blank = wgpuDeviceCreateTexture(g->device, &blank);
    g->blank_view = g->blank ? wgpuTextureCreateView(g->blank, NULL) : NULL;
    return !g->failed && g->blank_view;
}

#include "pipes.inc"

static void close_gpu(Gpu *g) {
    drop_pipes(g);
    if (g->blank_view) wgpuTextureViewRelease(g->blank_view);
    if (g->blank) wgpuTextureRelease(g->blank);
    if (g->linear) wgpuSamplerRelease(g->linear);
    if (g->nearest) wgpuSamplerRelease(g->nearest);
    for (uint32_t i = 0; i < 3; i++) if (g->layouts[i]) wgpuPipelineLayoutRelease(g->layouts[i]);
    for (uint32_t i = 0; i < 4; i++) if (g->groups[i]) wgpuBindGroupLayoutRelease(g->groups[i]);
    if (g->shader) wgpuShaderModuleRelease(g->shader);
    if (g->queue) wgpuQueueRelease(g->queue);
    if (g->device) wgpuDeviceRelease(g->device);
    if (g->adapter) wgpuAdapterRelease(g->adapter);
    if (g->instance) wgpuInstanceRelease(g->instance);
    free(g);
}

// A GPU of one backend that shows the window and takes our shaders, or null.
static Gpu *try_gpu(WGPUInstanceBackend backend, int worst, const UiSurface *window, WGPUSurface *surface) {
    Gpu *g = calloc(1, sizeof(Gpu));
    if (!g) return NULL;
    start_pipes(&g->pipes);
    if (find_adapter(g, backend, worst, getenv("UI_GPU"), window, surface) && open_device(g) && make_shared(g) && takes_shaders(g)) return g;
    if (*surface) wgpuSurfaceRelease(*surface);
    *surface = NULL;
    close_gpu(g);
    return NULL;
}

static Gpu *find_gpu(const UiSurface *window, WGPUSurface *surface) {
    Gpu *g = NULL;
#ifdef _WIN32
    g = try_gpu(WGPUInstanceBackend_DX12, RANK_SOFTWARE, window, surface);
    if (!g) g = try_gpu(WGPUInstanceBackend_Vulkan, RANK_SOFTWARE, window, surface);
#else
    const char *wish = getenv("UI_GPU");
    const bool opengl = wish && strcmp(wish, "opengl") == 0;
    if (!opengl) g = try_gpu(WGPUInstanceBackend_Vulkan, RANK_SOFTWARE, window, surface);
    if (!g && !opengl && drivers_left_out()) {
        // An old GPU has OpenGL alone, and is still quicker than none.
        g = try_gpu(WGPUInstanceBackend_GL, RANK_MUCH_POWER, window, surface);
        ask_every_driver();
        if (!g) g = try_gpu(WGPUInstanceBackend_Vulkan, RANK_SOFTWARE, window, surface);
    }
    if (!g) g = try_gpu(WGPUInstanceBackend_GL, RANK_SOFTWARE, window, surface);
#endif
    return g;
}

// The GPU of all windows, and what it shows this one on. Without a window `surface` stays null.
static Gpu *open_gpu(const UiSurface *window, WGPUSurface *surface) {
    if (window && window->kind == UI_HEADLESS) window = NULL;
    if (the_gpu && !the_gpu->lost) {
        if (window && !(*surface = make_surface(the_gpu, window))) return NULL;
        the_gpu->users++;
        return the_gpu;
    }
    Gpu *g = find_gpu(window, surface);
    if (!g) {
        fprintf(stderr, "ui renderer: found no GPU to draw with, and no driver that does without one\n");
        return NULL;
    }
    g->users = 1;
    the_gpu = g;
    make_pipes_ahead(g);
    return g;
}

static void leave_gpu(Gpu *g) {
    if (--g->users > 0) return;
    if (the_gpu == g) the_gpu = NULL;
    close_gpu(g);
}

// --------------------------------------------------------------------------------------------- Textures and instances

static void drop_texture_groups(UiRenderer *r) {
    for (uint32_t i = 0; i < TEXTURE_GROUPS; i++) {
        if (r->texture_groups[i].group) wgpuBindGroupRelease(r->texture_groups[i].group);
        r->texture_groups[i] = (TextureGroup){ 0 };
    }
}

static void drop_texture(UiRenderer *r, Texture *t) {
    if (!t->tex) return;
    // They name views, and a new view can get the address of an old one.
    drop_texture_groups(r);
    if (t->view) wgpuTextureViewRelease(t->view);
    wgpuTextureRelease(t->tex);
    *t = (Texture){ 0 };
}

static bool make_texture(UiRenderer *r, Texture *t, uint32_t w, uint32_t h, uint32_t levels, WGPUTextureFormat format, WGPUTextureUsage usage) {
    if (t->tex && t->w == w && t->h == h && t->format == format) return true;
    drop_texture(r, t);
    WGPUTextureDescriptor desc = WGPU_TEXTURE_DESCRIPTOR_INIT;
    desc.usage = usage;
    desc.size = (WGPUExtent3D){ w, h, 1 };
    desc.format = format;
    desc.mipLevelCount = levels;
    WGPUTexture tex = wgpuDeviceCreateTexture(r->gpu->device, &desc);
    if (!tex) return false;
    *t = (Texture){ tex, wgpuTextureCreateView(tex, NULL), w, h, format };
    if (t->view && !r->gpu->failed) return true;
    drop_texture(r, t);
    return false;
}

static WGPUTextureView level_view(const Texture *t, uint32_t level) {
    WGPUTextureViewDescriptor desc = WGPU_TEXTURE_VIEW_DESCRIPTOR_INIT;
    desc.format = t->format;
    desc.dimension = WGPUTextureViewDimension_2D;
    desc.baseMipLevel = level;
    desc.mipLevelCount = 1;
    desc.arrayLayerCount = 1;
    return wgpuTextureCreateView(t->tex, &desc);
}

static WGPUBindGroup make_texture_group(Gpu *g, const WGPUTextureView views[4]) {
    WGPUBindGroupEntry entries[6];
    memset(entries, 0, sizeof(entries));
    for (uint32_t i = 0; i < 6; i++) {
        entries[i].binding = i;
        if (i < 4) entries[i].textureView = views[i] ? views[i] : g->blank_view;
        else entries[i].sampler = i == 4 ? g->linear : g->nearest;
    }
    WGPUBindGroupDescriptor desc = WGPU_BIND_GROUP_DESCRIPTOR_INIT;
    desc.layout = g->groups[2];
    desc.entryCount = 6;
    desc.entries = entries;
    return wgpuDeviceCreateBindGroup(g->device, &desc);
}

// Frames use the same few combinations again and again.
static WGPUBindGroup texture_group(UiRenderer *r, WGPUTextureView a, WGPUTextureView b, WGPUTextureView c, WGPUTextureView d) {
    const WGPUTextureView views[4] = { a, b, c, d };
    for (uint32_t i = 0; i < TEXTURE_GROUPS; i++) {
        if (r->texture_groups[i].group && memcmp(r->texture_groups[i].views, views, sizeof(views)) == 0) return r->texture_groups[i].group;
    }
    TextureGroup *slot = &r->texture_groups[r->texture_group_n++ % TEXTURE_GROUPS];
    if (slot->group) wgpuBindGroupRelease(slot->group);
    memcpy(slot->views, views, sizeof(views));
    return slot->group = make_texture_group(r->gpu, views);
}

static WGPUBuffer make_buffer(Gpu *g, WGPUBufferUsage usage, uint64_t size) {
    WGPUBufferDescriptor desc = WGPU_BUFFER_DESCRIPTOR_INIT;
    desc.usage = usage | WGPUBufferUsage_CopyDst;
    desc.size = size;
    return wgpuDeviceCreateBuffer(g->device, &desc);
}

static WGPUBindGroup buffer_group(Gpu *g, uint32_t layout, const WGPUBuffer *buffers, const uint64_t *sizes, uint32_t n) {
    WGPUBindGroupEntry entries[2];
    memset(entries, 0, sizeof(entries));
    for (uint32_t i = 0; i < n; i++) {
        entries[i].binding = i;
        entries[i].buffer = buffers[i];
        entries[i].size = sizes[i];
    }
    WGPUBindGroupDescriptor desc = WGPU_BIND_GROUP_DESCRIPTOR_INIT;
    desc.layout = g->groups[layout];
    desc.entryCount = n;
    desc.entries = entries;
    return wgpuDeviceCreateBindGroup(g->device, &desc);
}

static void drop_instances(Instances *s) {
    if (s->group) wgpuBindGroupRelease(s->group);
    if (s->buffer) wgpuBufferRelease(s->buffer);
    free(s->items);
    free(s->at);
    *s = (Instances){ .stride = s->stride };
}

// Room for `need` of them. What was in it is kept.
static bool reserve(UiRenderer *r, Instances *s, uint32_t need) {
    if (need <= s->capacity) return true;
    uint32_t cap = s->capacity ? s->capacity : 64u;
    while (cap < need) cap *= 2u;
    Gpu *g = r->gpu;
    void *items = realloc(s->items, (size_t)cap * s->stride);
    if (!items) return false;
    s->items = items;
    TileBox *at = realloc(s->at, cap * sizeof(TileBox));
    if (!at) return false;
    s->at = at;
    uint64_t size = (uint64_t)cap * s->stride;
    WGPUBuffer buffer = make_buffer(g, WGPUBufferUsage_Storage, size);
    if (!buffer || g->failed) return false;
    if (s->group) wgpuBindGroupRelease(s->group);
    if (s->buffer) wgpuBufferRelease(s->buffer);
    s->group = NULL;
    s->buffer = buffer;
    s->capacity = cap;
    if (s == &r->clips) {
        if (r->frame_group) wgpuBindGroupRelease(r->frame_group);
        r->frame_group = buffer_group(g, 0, (WGPUBuffer[]){ r->frame_buffer, buffer }, (uint64_t[]){ sizeof(FrameData), size }, 2);
        return r->frame_group && !g->failed;
    }
    s->group = buffer_group(g, 1, &buffer, &size, 1);
    return s->group && !g->failed;
}

static void send(UiRenderer *r, const Instances *s, uint32_t n) {
    if (n) wgpuQueueWriteBuffer(r->gpu->queue, s->buffer, 0, s->items, (size_t)n * s->stride);
}

// The numbers for one draw. They go to the GPU with the frame, before it runs.
static uint32_t push_draw(UiRenderer *r, const void *data, size_t size) {
    if (r->draw_n == r->draw_cap) {
        uint32_t cap = r->draw_cap ? r->draw_cap * 2u : 32u;
        uint8_t *draws = realloc(r->draws, (size_t)cap * DRAW_STRIDE);
        if (!draws) return 0;
        r->draws = draws;
        r->draw_cap = cap;
    }
    uint8_t *at = r->draws + (size_t)r->draw_n * DRAW_STRIDE;
    memcpy(at, data, size);
    return r->draw_n++ * DRAW_STRIDE;
}

// Offsets are fixed when a pass is recorded, so the buffer has to be large enough before the first one.
static bool reserve_draws(UiRenderer *r, uint32_t need) {
    uint64_t size = (uint64_t)need * DRAW_STRIDE;
    if (r->draw_buffer && wgpuBufferGetSize(r->draw_buffer) >= size) return true;
    if (r->draw_group) wgpuBindGroupRelease(r->draw_group);
    if (r->draw_buffer) wgpuBufferRelease(r->draw_buffer);
    r->draw_group = NULL;
    r->draw_buffer = make_buffer(r->gpu, WGPUBufferUsage_Uniform, size);
    if (!r->draw_buffer) return false;
    r->draw_group = buffer_group(r->gpu, 3, &r->draw_buffer, (uint64_t[]){ DRAW_STRIDE }, 1);
    return r->draw_group && !r->gpu->failed;
}

// ------------------------------------------------------------------------------------------------------------- Images

static uint64_t image_key(UiTextureKind kind, uint32_t id) { return ((uint64_t)kind << 32 | id) + 1u; }

// The slot of a key, or the free one where it belongs. The table always has a free one.
static ImageSlot *image_slot(UiRenderer *r, uint64_t key) {
    if (!r->slot_cap) return NULL;
    uint32_t mask = r->slot_cap - 1u, at = (uint32_t)(key * 0x9E3779B97F4A7C15uLL >> 40) & mask;
    while (r->slots[at].key && r->slots[at].key != key) at = (at + 1u) & mask;
    return &r->slots[at];
}

static ImageSlot *image_of(UiRenderer *r, uint32_t image) {
    bool external = (image & UI_IMAGE_EXTERNAL) != 0u;
    ImageSlot *slot = image_slot(r, image_key(external ? UI_EXTERNAL : UI_IMAGE, image & ~UI_IMAGE_EXTERNAL));
    return slot && slot->key ? slot : NULL;
}

static void clear_slot(UiRenderer *r, ImageSlot *slot) {
    if (slot->group) wgpuBindGroupRelease(slot->group);
    drop_texture(r, &slot->texture);
    *slot = (ImageSlot){ 0 };
}

static bool grow_slots(UiRenderer *r) {
    if ((r->slot_n + 1u) * 2u <= r->slot_cap) return true;
    uint32_t old_cap = r->slot_cap, cap = old_cap ? old_cap * 2u : 64u;
    ImageSlot *old = r->slots, *slots = calloc(cap, sizeof(ImageSlot));
    if (!slots) return false;
    r->slots = slots;
    r->slot_cap = cap;
    for (uint32_t i = 0; i < old_cap; i++) if (old[i].key) *image_slot(r, old[i].key) = old[i];
    free(old);
    return true;
}

bool ui_renderer_upload_part(UiRenderer *r, UiTextureKey key, const uint8_t *pixels, uint32_t w, uint32_t h, uint32_t stride, uint32_t order, UiTexturePart part) {
    if (!r || r->gpu->lost || !pixels || !w || !h || w > r->gpu->max_size || h > r->gpu->max_size || stride < w * 4u || order > PixelOrder_Bgra8) return false;
    r->gpu->failed = false;
    if (!grow_slots(r)) return false;
    ImageSlot *slot = image_slot(r, image_key(key.kind, key.id));
    WGPUTextureFormat format = order == PixelOrder_Bgra8 ? WGPUTextureFormat_BGRA8UnormSrgb : WGPUTextureFormat_RGBA8UnormSrgb;
    // What is written now comes after all frames that are on their way, so a texture of the same size can stay.
    if (!slot->texture.tex || slot->texture.w != w || slot->texture.h != h || slot->texture.format != format) {
        Texture made = { 0 };
        if (!make_texture(r, &made, w, h, 1, format, WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopyDst)) return false;
        WGPUBindGroup group = make_texture_group(r->gpu, (WGPUTextureView[4]){ made.view });
        if (!group || r->gpu->failed) { drop_texture(r, &made); return false; }
        if (slot->key) clear_slot(r, slot);
        else r->slot_n++;
        slot->key = image_key(key.kind, key.id);
        slot->texture = made;
        slot->group = group;
        part = (UiTexturePart){ 0, 0, w, h };
    }
    if (!part.width || !part.height || part.x > w || part.y > h || part.width > w - part.x || part.height > h - part.y) return true;
    slot->version = ++r->versions;
    WGPUTexelCopyTextureInfo to = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
    to.texture = slot->texture.tex;
    to.origin = (WGPUOrigin3D){ part.x, part.y, 0 };
    WGPUTexelCopyBufferLayout layout = { .bytesPerRow = stride, .rowsPerImage = part.height };
    WGPUExtent3D size = { part.width, part.height, 1 };
    const uint8_t *from = pixels + (size_t)part.y * stride + (size_t)part.x * 4u;
    wgpuQueueWriteTexture(r->gpu->queue, &to, from, (size_t)stride * (part.height - 1u) + (size_t)part.width * 4u, &layout, &size);
    return !r->gpu->failed;
}
bool ui_renderer_upload(UiRenderer *r, UiTextureKey key, const uint8_t *pixels, uint32_t w, uint32_t h, uint32_t stride, uint32_t order) {
    return ui_renderer_upload_part(r, key, pixels, w, h, stride, order, (UiTexturePart){ 0, 0, w, h });
}

void ui_renderer_release(UiRenderer *r, UiTextureKey key) {
    ImageSlot *slot = r ? image_slot(r, image_key(key.kind, key.id)) : NULL;
    if (!slot || !slot->key) return;
    clear_slot(r, slot);
    r->slot_n--;
    // Those after it may have wanted its place.
    uint32_t mask = r->slot_cap - 1u, at = (uint32_t)(slot - r->slots);
    for (at = (at + 1u) & mask; r->slots[at].key; at = (at + 1u) & mask) {
        ImageSlot moved = r->slots[at];
        r->slots[at] = (ImageSlot){ 0 };
        *image_slot(r, moved.key) = moved;
    }
}

// ------------------------------------------------------------------------------------------------------- One frame

// One layer, the window or what lies over all of it: where its instances of each kind start and end, by band.
typedef struct { uint32_t start, end; } Range;
typedef struct {
    Range    quads, tris, images, strokes;
    uint32_t mask[UI_BAND_MASK_WORDS];
    uint32_t text_mask[UI_BAND_MASK_WORDS];
    Range    glyphs[UI_MAX_DRAW_BAND + 1u];
} Layer;

typedef struct {
    UiRenderer           *r;
    WGPUCommandEncoder    enc;
    WGPURenderPassEncoder pass;
    // The quads that are glass or a blur, in the order they are drawn.
    uint32_t              glass_ix[MAX_GLASS];
    uint32_t              glass_n;
    uint32_t              cuts, lenses; // how many bands with glass came before
    uint32_t              clip_n;
    // What changes.inc found: the places to draw again, and the stops for glass there, of which the page has the first.
    Area                  area;
    uint32_t              stop_n, page_stops, stop;
    enum { PAGE_DRAWN, PAGE_KEPT, PAGE_COPIED } page; // Drawn only, drawn and then kept, or taken from what was kept.
    uint32_t              clear_ix; // The quad that clears those places.
    WGPUColor             clear;
} Frame;

#include "times.inc"

static WGPURenderPassEncoder start_pass(UiRenderer *r, WGPUCommandEncoder enc, WGPUTextureView to, const WGPUColor *clear) {
    WGPURenderPassColorAttachment color = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
    color.view = to;
    color.loadOp = clear ? WGPULoadOp_Clear : WGPULoadOp_Load;
    color.storeOp = WGPUStoreOp_Store;
    if (clear) color.clearValue = *clear;
    WGPURenderPassDescriptor desc = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
    desc.colorAttachmentCount = 1;
    desc.colorAttachments = &color;
    WGPUPassTimestampWrites times;
    desc.timestampWrites = time_pass(r, &times);
    return wgpuCommandEncoderBeginRenderPass(enc, &desc);
}

static void draw(UiRenderer *r, WGPURenderPassEncoder pass, uint32_t corners, uint32_t n, uint32_t first) {
    wgpuRenderPassEncoderDraw(pass, corners, n, 0, first);
    r->cost.draws++;
}

static void end_pass(WGPURenderPassEncoder *pass) {
    if (!*pass) return;
    wgpuRenderPassEncoderEnd(*pass);
    wgpuRenderPassEncoderRelease(*pass);
    *pass = NULL;
}

static void only_in(WGPURenderPassEncoder pass, Pixels p) { wgpuRenderPassEncoderSetScissorRect(pass, p.x, p.y, p.w, p.h); }

// The pass that draws the window, which stops wherever glass needs what is drawn so far.
static WGPURenderPassEncoder window_pass(Frame *f) {
    if (!f->pass) {
        f->pass = start_pass(f->r, f->enc, f->r->target.view, NULL);
        if (f->pass) wgpuRenderPassEncoderSetBindGroup(f->pass, 0, f->r->frame_group, 0, NULL);
    }
    return f->pass;
}

static TileBox tiles_of_pixels(Pixels p) {
    return (TileBox){ (uint16_t)(p.x / TILE), (uint16_t)(p.y / TILE), (uint16_t)((p.x + p.w + TILE - 1u) / TILE), (uint16_t)((p.y + p.h + TILE - 1u) / TILE) };
}
static bool tiles_meet(TileBox a, TileBox b) { return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1; }

// Starts more draws only for more than this many that wouldn't be seen.
#define UNSEEN 32u

// The next ones from `*start` on that are in these tiles. False after the last.
static bool next_seen(const Instances *s, TileBox tiles, uint32_t *start, uint32_t *to, uint32_t end) {
    while (*start < end && !tiles_meet(s->at[*start], tiles)) ++*start;
    if (*start == end) return false;
    *to = *start + 1u;
    for (uint32_t i = *to; i < end && i - *to < UNSEEN; i++) if (tiles_meet(s->at[i], tiles)) *to = i + 1u;
    return true;
}

static bool any_seen(const Frame *f, const Instances *s, uint32_t start, uint32_t end) {
    uint32_t to;
    for (uint32_t i = 0; i < f->area.n; i++) {
        uint32_t at = start;
        if (next_seen(s, tiles_of_pixels(f->area.at[i]), &at, &to, end)) return true;
    }
    return false;
}

static void draw_instances(Frame *f, Pipe which, const Instances *s, WGPUBindGroup textures, uint32_t start, uint32_t end) {
    WGPURenderPassEncoder pass = any_seen(f, s, start, end) ? window_pass(f) : NULL;
    if (!pass) return;
    wgpuRenderPassEncoderSetPipeline(pass, pipe(f->r->gpu, which));
    wgpuRenderPassEncoderSetBindGroup(pass, 1, s->group, 0, NULL);
    if (textures) wgpuRenderPassEncoderSetBindGroup(pass, 2, textures, 0, NULL);
    for (uint32_t i = 0; i < f->area.n; i++) {
        const TileBox tiles = tiles_of_pixels(f->area.at[i]);
        only_in(pass, f->area.at[i]);
        for (uint32_t from = start, to; next_seen(s, tiles, &from, &to, end); from = to) draw(f->r, pass, 6, to - from, from);
    }
}

static void draw_images(Frame *f, uint32_t start, uint32_t end) {
    const ImageInst *images = f->r->images.items;
    for (uint32_t next; start < end; start = next) {
        for (next = start + 1u; next < end && images[next].image == images[start].image;) next++;
        ImageSlot *slot = image_of(f->r, images[start].image);
        if (slot) draw_instances(f, PIPE_IMAGE, &f->r->images, slot->group, start, next);
    }
}

#include "halves.inc"

static Pipe glyph_pipe(const GlyphInst *g) {
    float green = half_at(&g->color, 1), alpha = half_at(&g->color, 3);
    if (alpha < 0.0f) return PIPE_GLYPH_COLOR;
    // Dark vibrant ink is taken away from what is under it (vibrant_ink in the shaders).
    return g->clip_ix >> 30u == 3u && green < 0.2f * alpha ? PIPE_GLYPH_LESS : PIPE_GLYPH;
}

static void draw_glyphs(Frame *f, uint32_t start, uint32_t end) {
    UiRenderer *r = f->r;
    const GlyphInst *glyphs = r->glyphs.items;
    for (uint32_t next; start < end; start = next) {
        Pipe which = glyph_pipe(&glyphs[start]);
        for (next = start + 1u; next < end && glyph_pipe(&glyphs[next]) == which;) next++;
        const Texture *atlas = which == PIPE_GLYPH_COLOR ? &r->color_atlas : &r->atlas;
        if (atlas->view) draw_instances(f, which, &r->glyphs, texture_group(r, atlas->view, NULL, NULL, NULL), start, next);
    }
}

static void take_looks(UiRenderer *r);
#include "changes.inc"
#include "glass.inc"
#include "looks.inc"
#include "plain.inc"

// A walk through the bands of a layer: the one it is at, and what of each kind that one has.
typedef struct { uint32_t band; Range quads, tris, images, strokes, glyphs; } Band;
static Band before_bands(const Layer *l) {
    return (Band){ UINT32_MAX, { 0, l->quads.start }, { 0, l->tris.start }, { 0, l->images.start }, { 0, l->strokes.start }, { 0, 0 } };
}

// Goes on to the next band, if that one comes before `end`.
static bool next_band(const UiRenderer *r, const Layer *l, Band *at, uint32_t end) {
    const uint32_t b = ui_band_mask_next(l->mask, at->band + 1u);
    if (b > UI_MAX_DRAW_BAND || b >= end) return false;
    at->band = b;
    at->quads = (Range){ at->quads.end, ui_quad_band_end(r->quads.items, at->quads.end, l->quads.end, b) };
    at->tris = (Range){ at->tris.end, ui_tri_band_end(r->tris.items, at->tris.end, l->tris.end, b) };
    at->images = (Range){ at->images.end, ui_image_band_end(r->images.items, at->images.end, l->images.end, b) };
    at->strokes = (Range){ at->strokes.end, ui_stroke_band_end(r->strokes.items, at->strokes.end, l->strokes.end, b) };
    at->glyphs = l->glyphs[b];
    return true;
}
#define ALL_BANDS (UI_MAX_DRAW_BAND + 1u)

static void draw_bands(Frame *f, const Layer *l, Band *at, uint32_t end) {
    while (next_band(f->r, l, at, end)) {
        draw_glass(f, at->quads.end);
        draw_quads(f, at->quads.start, at->quads.end);
        draw_instances(f, PIPE_TRI, &f->r->tris, NULL, at->tris.start, at->tris.end);
        draw_images(f, at->images.start, at->images.end);
        draw_instances(f, PIPE_STROKE, &f->r->strokes, NULL, at->strokes.start, at->strokes.end);
        draw_glyphs(f, at->glyphs.start, at->glyphs.end);
    }
}

// Notes all of it in the same order.
static void plan_bands(Frame *f, const Layer *l, Band *at, uint32_t end) {
    while (next_band(f->r, l, at, end)) {
        plan_glass(f, at->quads.start, at->quads.end);
        note_quads(f, at->quads.start, at->quads.end);
        note_tris(f, at->tris.start, at->tris.end);
        note_images(f, at->images.start, at->images.end);
        note_strokes(f, at->strokes.start, at->strokes.end);
        note_glyphs(f, at->glyphs.start, at->glyphs.end);
    }
}

// The page also has the bands of the upper layer that stay within the toolbar. Those end at the first one that reaches
// the page itself, or has the buttons of the window.
static uint32_t toolbar_end(const UiRenderer *r, const Layer *l) {
    const QuadInst *quads = r->quads.items;
    const GlyphInst *glyphs = r->glyphs.items;
    if (l->images.end > l->images.start || l->tris.end > l->tris.start || l->strokes.end > l->strokes.start) return 0u;
    const float line = r->height * 0.15f;
    Band at = before_bands(l);
    uint32_t end = 0u;
    while (next_band(r, l, &at, UI_MAX_DRAW_BAND)) {
        // The last text band can share its number with a menu that has just opened.
        if (at.quads.end == at.quads.start && ui_band_mask_next(l->mask, at.band + 1u) >= UI_MAX_DRAW_BAND) break;
        for (uint32_t i = at.quads.start; i < at.quads.end; i++) if (quads[i].rect[1] + quads[i].rect[3] > line) return end;
        for (uint32_t i = at.glyphs.start; i < at.glyphs.end; i++) if (glyphs[i].pos[1] / r->extent.scale > line) return end;
        end = at.band + 1u;
    }
    return end;
}

// Whether all that has to be drawn again is in the kept page, up to where the menus begin.
static bool page_has_it(const Frame *f) {
    const UiRenderer *r = f->r;
    const Tiles *t = &r->tiles;
    if (!r->page.tex || r->page.w != t->w || r->page.h != t->h) return false;
    for (uint32_t i = 0; i < f->page_stops; i++) if (stop_has_work(&r->glass.stops[i])) return false;
    for (uint32_t i = 0; i < f->area.n; i++) {
        EACH_TILE(t, tiles_of_pixels(f->area.at[i]), k) if (t->page[k] != t->below[k]) return false;
    }
    return true;
}

// Finds out what has to be drawn, and how. Returns where the page ends in the upper layer.
static uint32_t plan_frame(Frame *f, const Layer layers[2]) {
    UiRenderer *r = f->r;
    Tiles *t = &r->tiles;
    uint64_t empty = 1u;
    sum_add(&empty, &f->clear, sizeof(f->clear));
    for (uint32_t i = 0; i < t->n; i++) t->now[i] = empty;
    memset(t->redraw, 0, t->n);
    Band low = before_bands(&layers[0]), up = before_bands(&layers[1]);
    // Without a GPU the page under a menu can cost more than the menu, so it is kept apart while there is an upper layer.
    const bool keeps = r->gpu->info.kind == UI_GPU_SOFTWARE && layers[0].quads.end && layers[1].quads.end > layers[1].quads.start;
    const uint32_t end = keeps ? toolbar_end(r, &layers[1]) : 0u;
    plan_bands(f, &layers[0], &low, ALL_BANDS);
    plan_bands(f, &layers[1], &up, end);
    f->page_stops = f->stop_n;
    r->page_cuts = f->cuts;
    memcpy(t->below, t->now, t->n * sizeof(Sums));
    plan_bands(f, &layers[1], &up, ALL_BANDS);
    for (uint32_t i = 0; i < t->n; i++) t->redraw[i] |= t->now[i] != t->shown[i];
    // Blurs read a little around what they draw, and there the frame has to be half done as well.
    f->area = area_of(t, t->redraw, (uint32_t)ceilf(1.5f * r->extent.scale) + 3u);
    f->page = !keeps ? PAGE_DRAWN : page_has_it(f) ? PAGE_COPIED : PAGE_KEPT;
    return end;
}

static void copy_page(Frame *f, const Texture *from, const Texture *to) {
    for (uint32_t i = 0; i < f->area.n; i++) copy_pixels(f, from->tex, to->tex, f->area.at[i], f->area.at[i].x, f->area.at[i].y);
}

static void draw_page(Frame *f, const Layer layers[2], Band *up, uint32_t end) {
    UiRenderer *r = f->r;
    Tiles *t = &r->tiles;
    if (f->page == PAGE_COPIED) {
        copy_page(f, &r->page, &r->target);
        f->stop = f->page_stops;
        while (next_band(r, &layers[1], up, end)) {}
        return;
    }
    const bool all = area_is_all(t, &f->area);
    if (f->area.n) f->pass = start_pass(r, f->enc, r->target.view, all ? &f->clear : NULL);
    if (f->pass) wgpuRenderPassEncoderSetBindGroup(f->pass, 0, r->frame_group, 0, NULL);
    if (f->pass && !all) clear_area(f);
    Band low = before_bands(&layers[0]);
    draw_bands(f, &layers[0], &low, ALL_BANDS);
    draw_bands(f, &layers[1], up, end);
    if (f->page != PAGE_KEPT || !f->area.n || !make_texture(r, &r->page, t->w, t->h, 1, TARGET_FORMAT,
            WGPUTextureUsage_CopySrc | WGPUTextureUsage_CopyDst | WGPUTextureUsage_TextureBinding)) return;
    end_pass(&f->pass);
    copy_page(f, &r->target, &r->page);
    for (uint32_t i = 0; i < f->area.n; i++) {
        // At the edge only a part of a tile was drawn. What was old in it is a mix now.
        EACH_TILE(t, tiles_of_pixels(f->area.at[i]), k) t->page[k] = t->redraw[k] || all ? t->below[k] : t->page[k] == t->below[k] ? t->page[k] : 0u;
    }
}

// Puts the instances of one kind in the order they are drawn in, and tells both layers where theirs are.
#define SPLIT(field, partition)                                                                                    \
    do {                                                                                                           \
        uint32_t lower = 0, upper = 0, low_mask[UI_BAND_MASK_WORDS], up_mask[UI_BAND_MASK_WORDS];                  \
        partition(frame->field, field##_n, clip_n, r->field.items, r->field.capacity, &lower, NULL, low_mask, &upper, NULL, up_mask); \
        layers[0].field = (Range){ 0, lower };                                                                     \
        layers[1].field = (Range){ lower, lower + upper };                                                         \
        ui_band_mask_or(layers[0].mask, low_mask);                                                                 \
        ui_band_mask_or(layers[1].mask, up_mask);                                                                  \
    } while (0)

// The words of both layers. Returns how many glyphs there are, or UINT32_MAX when they don't fit.
static uint32_t shape(UiRenderer *r, const UiFrame *frame, const UiGlyphSource *source, Layer layers[2], uint32_t *clip_n) {
    uint32_t total = 0, frame_clips = *clip_n;
    for (;;) {
        total = 0;
        *clip_n = frame_clips;
        for (uint32_t over = 0; over < 2u; over++) {
            Layer *l = &layers[over];
            for (uint32_t b = ui_band_mask_next(l->mask, 0u); b <= UI_MAX_DRAW_BAND; b = ui_band_mask_next(l->mask, b + 1u)) {
                l->glyphs[b].start = total;
                if (ui_band_mask_has(l->text_mask, b)) {
                    total = source->shape(source->context, frame, over, b, r->glyphs.items, total, r->glyphs.capacity,
                        r->clips.items, clip_n, min_u32(r->clips.capacity, UI_CLIP_CAP));
                }
                l->glyphs[b].end = total;
            }
        }
        if (total < r->glyphs.capacity || r->glyphs.capacity >= MAX_GLYPHS) return total;
        if (!reserve(r, &r->glyphs, r->glyphs.capacity * 2u)) return UINT32_MAX;
    }
}

static bool send_atlas(UiRenderer *r, Texture *t, WGPUTextureFormat format, uint32_t texel,
    const uint8_t *(*atlas)(void *, uint32_t *, uint32_t *, uint32_t *, uint32_t *), void *context) {
    uint32_t w = 0, h = 0, from = 0, to = 0;
    const uint8_t *px = atlas ? atlas(context, &w, &h, &from, &to) : NULL;
    if (!px || !w || !h || w > r->gpu->max_size || h > r->gpu->max_size) return true;
    if (!make_texture(r, t, w, h, 1, format, WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopyDst)) return false;
    to = min_u32(to, h);
    if (from >= to) return true;
    if (from == 0u) r->atlas_version++;
    WGPUTexelCopyTextureInfo dst = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
    dst.texture = t->tex;
    dst.origin.y = from;
    WGPUTexelCopyBufferLayout layout = { .bytesPerRow = w * texel, .rowsPerImage = to - from };
    WGPUExtent3D size = { w, to - from, 1 };
    wgpuQueueWriteTexture(r->gpu->queue, &dst, px + (size_t)from * w * texel, (size_t)(to - from) * w * texel, &layout, &size);
    return !r->gpu->failed;
}

static bool make_target(UiRenderer *r) {
    return make_texture(r, &r->target, r->extent.width_px, r->extent.height_px, 1, TARGET_FORMAT,
        WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_CopySrc | WGPUTextureUsage_CopyDst | WGPUTextureUsage_TextureBinding);
}

#include "show.inc"

static void on_done(WGPUQueueWorkDoneStatus status, WGPUStringView message, void *done, void *serial) {
    (void)status; (void)message;
    uint64_t *at = done, n = (uint64_t)(uintptr_t)serial;
    if (n > *at) *at = n;
}

static bool submit(UiRenderer *r, WGPUCommandEncoder enc) {
    WGPUCommandBuffer commands = r->gpu->failed ? NULL : wgpuCommandEncoderFinish(enc, NULL);
    wgpuCommandEncoderRelease(enc);
    bool ok = commands && !r->gpu->failed && !r->gpu->lost;
    if (ok) {
        if (r->draw_n) wgpuQueueWriteBuffer(r->gpu->queue, r->draw_buffer, 0, r->draws, (size_t)r->draw_n * DRAW_STRIDE);
        wgpuQueueSubmit(r->gpu->queue, 1, &commands);
        WGPUQueueWorkDoneCallbackInfo done = WGPU_QUEUE_WORK_DONE_CALLBACK_INFO_INIT;
        done.mode = WGPUCallbackMode_AllowSpontaneous;
        done.callback = on_done;
        done.userdata1 = &r->done;
        done.userdata2 = (void *)(uintptr_t)++r->submitted;
        wgpuQueueOnSubmittedWorkDone(r->gpu->queue, done);
    }
    if (commands) wgpuCommandBufferRelease(commands);
    return ok && !r->gpu->failed;
}

uint64_t ui_renderer_draw(UiRenderer *r, const UiFrame *frame, const UiGlyphSource *source) {
    if (!r || !frame || r->gpu->lost) return 0;
    Gpu *g = r->gpu;
    uint64_t start = now_us();
    g->failed = false;
    r->cost = (UiFrameCost){ 0 };
    wgpuDevicePoll(g->device, false, NULL);
    const uint32_t quads_n = frame->quads ? frame->quad_count : 0u, tris_n = frame->tris ? frame->tri_count : 0u;
    const uint32_t images_n = frame->images ? frame->image_count : 0u, strokes_n = frame->strokes ? frame->stroke_count : 0u;
    const uint32_t runs_n = source && source->shape && frame->runs && frame->text ? frame->run_count : 0u;
    const uint32_t icons_n = source && source->shape && frame->icons ? frame->icon_count : 0u;
    const bool has_glyphs = runs_n || icons_n;
    uint32_t clip_n = frame->clips ? min_u32(frame->clip_count, UI_CLIP_CAP) : 0u;
    // Each run and each icon adds one clip at most, and isn't drawn without room for it.
    uint64_t clip_room = (uint64_t)clip_n + runs_n + icons_n + 1u;
    if (!make_target(r) || !open_tiles(r) || !reserve(r, &r->quads, quads_n + 1u) || !reserve(r, &r->tris, tris_n) || !reserve(r, &r->images, images_n)
        || !reserve(r, &r->strokes, strokes_n) || !reserve(r, &r->clips, clip_room < UI_CLIP_CAP ? (uint32_t)clip_room : UI_CLIP_CAP)
        || !reserve(r, &r->glyphs, has_glyphs ? 1024u : 0u)) return 0;
    if (!r->glass.stops && !(r->glass.stops = calloc(MAX_GLASS, sizeof(Stop)))) return 0;
    if (clip_n) memcpy(r->clips.items, frame->clips, (size_t)clip_n * sizeof(ClipRect));
    else memset(r->clips.items, 0, sizeof(ClipRect));

    static _Thread_local Layer layers[2];
    memset(layers, 0, sizeof(layers));
    SPLIT(quads, ui_partition_quads_banded);
    SPLIT(tris, ui_partition_tris_banded);
    SPLIT(images, ui_partition_images_banded);
    SPLIT(strokes, ui_partition_strokes_banded);
    for (uint32_t i = 0; i < runs_n; i++) {
        const TextRun *run = &frame->runs[i];
        if (!run->size_milli || !run->byte_len || !run->rgba[3]) continue;
        ui_band_mask_set(layers[(run->align & 0x80u) != 0u].text_mask, ui_run_band(run));
    }
    for (uint32_t i = 0; frame->icons && i < frame->icon_count; i++) {
        const IconRun *icon = &frame->icons[i];
        if ((icon->kind & UI_ICON_KIND_MASK) != UI_ICON_PREWARM) ui_band_mask_set(layers[(icon->kind & UI_ICON_OVERLAY) != 0u].text_mask, ui_icon_band(icon));
    }
    for (uint32_t i = 0; i < 2u; i++) ui_band_mask_or(layers[i].mask, layers[i].text_mask);
    uint32_t glyph_n = has_glyphs ? shape(r, frame, source, layers, &clip_n) : 0u;
    if (glyph_n == UINT32_MAX) return 0;
    if (has_glyphs && (!send_atlas(r, &r->atlas, WGPUTextureFormat_R8Unorm, 1u, source->atlas, source->context)
        || !send_atlas(r, &r->color_atlas, WGPUTextureFormat_RGBA8Unorm, 4u, source->color_atlas, source->context))) {
        if (source->invalidate) source->invalidate(source->context);
        return 0;
    }

    const float a = (float)(frame->clear_rgba & 255u) / 255.0f, by = a / 255.0f;
    Frame f = { .r = r, .clear_ix = layers[1].quads.end };
    f.clear = (WGPUColor){ (float)(frame->clear_rgba >> 24) * by, (float)(frame->clear_rgba >> 16 & 255u) * by, (float)(frame->clear_rgba >> 8 & 255u) * by, a };
    r->is_clear = a < 1.0f;
    find_glass(&f, layers[1].quads.end);
    if (!note_clips(&f, clip_n)) return 0;
    const uint32_t page_end = plan_frame(&f, layers);
    put_clear(&f);
    const float px[2] = { (float)r->extent.width_px, (float)r->extent.height_px };
    FrameData data = { { r->width, r->height }, r->extent.scale, r->frame_ix++, { px[0], px[1] }, { px[0], px[1] } };
    wgpuQueueWriteBuffer(g->queue, r->frame_buffer, 0, &data, sizeof(data));
    send(r, &r->quads, f.clear_ix + 1u);
    send(r, &r->tris, layers[1].tris.end);
    send(r, &r->images, layers[1].images.end);
    send(r, &r->strokes, layers[1].strokes.end);
    send(r, &r->glyphs, glyph_n);
    send(r, &r->clips, max_u32(clip_n, 1u));

    r->draw_n = 0;
    // The window, and for each band with glass seven at most beside its pieces: the blur, the films and the look.
    if (reserve_draws(r, 1u + f.glass_n * 8u)) f.enc = wgpuDeviceCreateCommandEncoder(g->device, NULL);
    if (!f.enc) {
        forget_all(r);
        return 0;
    }
    start_times(r);
    Band up = before_bands(&layers[1]);
    draw_page(&f, layers, &up, page_end);
    draw_bands(&f, &layers[1], &up, ALL_BANDS);
    end_pass(&f.pass);
    copy_looks(r, f.enc);
    uint64_t waited = 0;
    bool shows = r->surface && !(frame->flags & UI_PRESENT_OFFSCREEN);
    WGPUTexture shown = shows ? show_frame(&f, frame, &waited) : NULL;
    copy_times(r, f.enc);
    bool ok = submit(r, f.enc);
    if (!ok) forget_all(r);
    else {
        memcpy(r->tiles.shown, r->tiles.now, r->tiles.n * sizeof(Sums));
        read_looks(r);
        read_times(r);
    }
    if (shown) {
        // Some systems take the picture only once an older one is off the screen, or copy it right here.
        const uint64_t given = now_us();
        if (ok) wgpuSurfacePresent(r->surface);
        waited += now_us() - given;
        wgpuTextureRelease(shown);
    }
    r->last_cuts = f.cuts;
    glass_rests(r, f.glass_n > 0u);
    if (!ok || (shows && !shown)) return 0;
    r->cost.frame = r->submitted;
    r->cost.wait_ns = waited * 1000u;
    uint64_t took = now_us() - start;
    return took > waited + 1u ? took - waited : 1u;
}

// A menu is glass over the page. Blurs the kept page for it while the window rests, so that the first one opens at once.
void ui_renderer_prepare_overlay(UiRenderer *r) {
    if (!r || !r->page.tex || !r->tiles.n || r->gpu->lost || r->page_cuts != r->last_cuts || r->page_cuts >= GLASS_CUTS || ui_renderer_pending(r, 0)) return;
    Tiles *t = &r->tiles;
    GlassCut *cut = &r->glass.cuts[r->page_cuts];
    if (memcmp(t->page, t->below, t->n * sizeof(Sums)) != 0 || !blur_textures(r, cut)) return;
    bool fresh = false;
    for (uint32_t i = 0; i < t->n; i++) fresh |= t->fresh[i] = cut->seen[i] != t->page[i];
    if (!fresh && cut->fitting == cut->levels) return;
    Frame f = { .r = r, .enc = wgpuDeviceCreateCommandEncoder(r->gpu->device, NULL) };
    if (!f.enc) return;
    Area area;
    plan_fresh(r, cut, t->page, &area);
    r->draw_n = 0;
    glass_blur(&f, cut, &area, cut->levels, cut->fitting, r->page.view);
    cut->fitting = cut->levels;
    if (!submit(r, f.enc)) forget_all(r);
}

uint64_t ui_renderer_pending(UiRenderer *r, uint64_t token) {
    if (!r || r->gpu->lost) return 0;
    if (!token) token = r->submitted;
    if (r->done < token || r->glass.reading) wgpuDevicePoll(r->gpu->device, false, NULL);
    return r->done < token || r->glass.reading ? token : 0;
}

static void on_map(WGPUMapAsyncStatus status, WGPUStringView message, void *out, void *unused) {
    (void)message; (void)unused;
    *(int *)out = status == WGPUMapAsyncStatus_Success ? 1 : -1;
}

void ui_renderer_wait(UiRenderer *r) {
    if (r && !r->gpu->lost && ui_renderer_pending(r, 0)) wgpuDevicePoll(r->gpu->device, true, NULL);
}

bool ui_renderer_read(UiRenderer *r, uint8_t *bgra, uint64_t capacity) {
    if (!r || !bgra || !r->target.tex || r->gpu->lost) return false;
    Gpu *g = r->gpu;
    const uint32_t w = r->target.w, h = r->target.h, row = (w * 4u + 255u) & ~255u;
    if (capacity < (uint64_t)w * h * 4u) return false;
    g->failed = false;
    WGPUBufferDescriptor desc = WGPU_BUFFER_DESCRIPTOR_INIT;
    desc.usage = WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead;
    desc.size = (uint64_t)row * h;
    WGPUBuffer buffer = wgpuDeviceCreateBuffer(g->device, &desc);
    WGPUCommandEncoder enc = buffer && !g->failed ? wgpuDeviceCreateCommandEncoder(g->device, NULL) : NULL;
    if (!enc) { if (buffer) wgpuBufferRelease(buffer); return false; }
    WGPUTexelCopyTextureInfo from = WGPU_TEXEL_COPY_TEXTURE_INFO_INIT;
    from.texture = r->target.tex;
    WGPUTexelCopyBufferInfo to = { .layout = { .bytesPerRow = row, .rowsPerImage = h }, .buffer = buffer };
    WGPUExtent3D size = { w, h, 1 };
    wgpuCommandEncoderCopyTextureToBuffer(enc, &from, &to, &size);
    r->draw_n = 0;
    int mapped = 0;
    bool ok = submit(r, enc);
    if (ok) {
        WGPUBufferMapCallbackInfo done = WGPU_BUFFER_MAP_CALLBACK_INFO_INIT;
        done.mode = WGPUCallbackMode_AllowSpontaneous;
        done.callback = on_map;
        done.userdata1 = &mapped;
        wgpuBufferMapAsync(buffer, WGPUMapMode_Read, 0, desc.size, done);
        while (!mapped && !g->failed && !g->lost) wgpuDevicePoll(g->device, true, NULL);
    }
    const uint8_t *bytes = mapped == 1 ? wgpuBufferGetConstMappedRange(buffer, 0, desc.size) : NULL;
    for (uint32_t y = 0; bytes && y < h; y++) memcpy(bgra + (size_t)y * w * 4u, bytes + (size_t)y * row, (size_t)w * 4u);
    if (mapped == 1) wgpuBufferUnmap(buffer);
    wgpuBufferRelease(buffer);
    return bytes != NULL;
}

// -------------------------------------------------------------------------------------------------------- Lifetime

static bool extent_ok(const UiRenderer *r, UiExtent e) {
    return e.width_px && e.height_px && e.width_px <= r->gpu->max_size && e.height_px <= r->gpu->max_size && isfinite(e.scale) && e.scale >= 0.1f;
}

bool ui_renderer_resize(UiRenderer *r, UiExtent extent) {
    if (!r || !extent_ok(r, extent)) return false;
    if (extent.width_px != r->extent.width_px || extent.height_px != r->extent.height_px || extent.margin_px != r->extent.margin_px) r->configured = false;
    r->extent = extent;
    r->width = (float)extent.width_px / extent.scale;
    r->height = (float)extent.height_px / extent.scale;
    return true;
}

UiRenderer *ui_renderer_create(const UiSurface *surface, UiExtent extent) {
    UiRenderer *r = calloc(1, sizeof(UiRenderer));
    if (!r) return NULL;
    WGPUSurface shown = NULL;
    r->gpu = open_gpu(surface, &shown);
    if (!r->gpu) { free(r); return NULL; }
    r->gpu->failed = false;
    r->quads.stride = sizeof(QuadInst);
    r->tris.stride = sizeof(TriInst);
    r->glyphs.stride = sizeof(GlyphInst);
    r->strokes.stride = sizeof(StrokeInst);
    r->images.stride = sizeof(ImageInst);
    r->clips.stride = sizeof(ClipRect);
    r->frame_buffer = make_buffer(r->gpu, WGPUBufferUsage_Uniform, sizeof(FrameData));
    r->surface = shown;
    if (!r->frame_buffer || !ui_renderer_resize(r, extent) || (shown && !open_surface(r, surface->kind))) {
        ui_renderer_destroy(r);
        return NULL;
    }
    return r;
}

void ui_renderer_destroy(UiRenderer *r) {
    if (!r) return;
    Gpu *g = r->gpu;
    // The answers of the GPU go to this renderer, so wait for them all.
    if (!g->lost) wgpuDevicePoll(g->device, true, NULL);
    close_glass(r);
    close_times(r);
    for (uint32_t i = 0; i < r->slot_cap; i++) if (r->slots[i].key) clear_slot(r, &r->slots[i]);
    free(r->slots);
    drop_texture(r, &r->atlas);
    drop_texture(r, &r->color_atlas);
    drop_texture(r, &r->page);
    close_tiles(&r->tiles);
    free(r->clip_notes);
    drop_texture(r, &r->target);
    drop_texture_groups(r);
    Instances *all[] = { &r->quads, &r->tris, &r->glyphs, &r->strokes, &r->images, &r->clips };
    for (uint32_t i = 0; i < 6u; i++) drop_instances(all[i]);
    if (r->frame_group) wgpuBindGroupRelease(r->frame_group);
    if (r->frame_buffer) wgpuBufferRelease(r->frame_buffer);
    if (r->draw_group) wgpuBindGroupRelease(r->draw_group);
    if (r->draw_buffer) wgpuBufferRelease(r->draw_buffer);
    free(r->draws);
    if (r->surface) {
        if (r->configured) wgpuSurfaceUnconfigure(r->surface);
        wgpuSurfaceRelease(r->surface);
    }
    leave_gpu(g);
    free(r);
}

void ui_renderer_cost(UiRenderer *r, UiFrameCost *cost) {
    if (r && cost) *cost = r->cost;
}

void ui_renderer_info(UiRenderer *r, UiGpuInfo *info) {
    if (r && info) *info = r->gpu->info;
}
