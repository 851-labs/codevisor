// Only for host integration tests. One uniform clear, with no scene rendering. In a window that can be clear, a green spot
// in its corner says that the frame is there.
#define COBJMACROS
#include <windows.h>
#include <d3d11_1.h>
#include <dxgi1_2.h>
#include "../ui_renderer.h"

struct UiRenderer {
    UiExtent size;
    ID3D11Device *device;
    ID3D11DeviceContext *context;
    IDXGISwapChain *chain;
    ID3D11Texture2D *buffer;
    ID3D11RenderTargetView *target;
};

#define DROP(object)                                                                                                   \
    do {                                                                                                               \
        if (object) {                                                                                                  \
            IUnknown_Release((IUnknown *)(object));                                                                    \
            object = NULL;                                                                                             \
        }                                                                                                              \
    } while (0)
void ui_renderer_destroy(UiRenderer *r) {
    DROP(r->target);
    DROP(r->buffer);
    DROP(r->chain);
    DROP(r->context);
    DROP(r->device);
    free(r);
}
// What wgpu does with a panel of WinUI.
typedef struct SwapChainPanel SwapChainPanel;
struct SwapChainPanel {
    const struct {
        void *query;
        ULONG(STDMETHODCALLTYPE *AddRef)(SwapChainPanel *);
        ULONG(STDMETHODCALLTYPE *Release)(SwapChainPanel *);
        HRESULT(STDMETHODCALLTYPE *SetSwapChain)(SwapChainPanel *, IDXGISwapChain *);
    } *lpVtbl;
};
static HRESULT open_panel(UiRenderer *r, SwapChainPanel *panel, UiExtent size) {
    DXGI_SWAP_CHAIN_DESC1 desc = {.Width = size.width_px,
                                  .Height = size.height_px,
                                  .Format = DXGI_FORMAT_B8G8R8A8_UNORM,
                                  .SampleDesc.Count = 1,
                                  .BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT,
                                  .BufferCount = 2,
                                  .SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD,
                                  .AlphaMode = DXGI_ALPHA_MODE_PREMULTIPLIED};
    IDXGIFactory2 *factory = NULL;
    IDXGISwapChain1 *chain = NULL;
    HRESULT hr = CreateDXGIFactory1(&IID_IDXGIFactory2, (void **)&factory);
    if (SUCCEEDED(hr))
        hr = IDXGIFactory2_CreateSwapChainForComposition(factory, (IUnknown *)r->device, &desc, NULL, &chain);
    r->chain = (IDXGISwapChain *)chain;
    DROP(factory);
    return FAILED(hr) ? hr : panel->lpVtbl->SetSwapChain(panel, r->chain);
}
bool ui_renderer_resize(UiRenderer *r, UiExtent size) {
    if (!size.width_px || !size.height_px)
        return false;
    DROP(r->target);
    DROP(r->buffer);
    r->size = size;
    HRESULT hr;
    if (r->chain) {
        hr = IDXGISwapChain_ResizeBuffers(r->chain, 0, size.width_px, size.height_px, DXGI_FORMAT_UNKNOWN, 0);
        if (SUCCEEDED(hr))
            hr = IDXGISwapChain_GetBuffer(r->chain, 0, &IID_ID3D11Texture2D, (void **)&r->buffer);
    } else {
        D3D11_TEXTURE2D_DESC desc = {.Width = size.width_px,
                                     .Height = size.height_px,
                                     .ArraySize = 1,
                                     .MipLevels = 1,
                                     .Format = DXGI_FORMAT_B8G8R8A8_UNORM,
                                     .SampleDesc.Count = 1,
                                     .BindFlags = D3D11_BIND_RENDER_TARGET};
        hr = ID3D11Device_CreateTexture2D(r->device, &desc, NULL, &r->buffer);
    }
    return SUCCEEDED(hr) &&
           SUCCEEDED(ID3D11Device_CreateRenderTargetView(r->device, (ID3D11Resource *)r->buffer, NULL, &r->target));
}
UiRenderer *ui_renderer_create(const UiSurface *s, UiExtent size) {
    UiRenderer *r = calloc(1, sizeof(*r));
    if (!r)
        return NULL;
    DXGI_SWAP_CHAIN_DESC desc = {.BufferCount = 2,
                                 .BufferDesc.Format = DXGI_FORMAT_B8G8R8A8_UNORM,
                                 .BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT,
                                 .SampleDesc.Count = 1,
                                 .Windowed = TRUE,
                                 .SwapEffect = DXGI_SWAP_EFFECT_FLIP_DISCARD};
    SwapChainPanel *panel = s->kind == UI_WIN32 ? s->win32.panel : NULL;
    if (s->kind == UI_WIN32 && !panel)
        desc.OutputWindow = s->win32.hwnd;
    HRESULT hr = D3D11CreateDeviceAndSwapChain(NULL, D3D_DRIVER_TYPE_WARP, NULL, 0, NULL, 0, D3D11_SDK_VERSION,
                                               desc.OutputWindow ? &desc : NULL, desc.OutputWindow ? &r->chain : NULL,
                                               &r->device, NULL, &r->context);
    if (SUCCEEDED(hr) && panel)
        hr = open_panel(r, panel, size);
    if (FAILED(hr) || !ui_renderer_resize(r, size)) {
        ui_renderer_destroy(r);
        return NULL;
    }
    return r;
}
uint64_t ui_renderer_draw(UiRenderer *r, const UiFrame *frame, const UiGlyphSource *glyphs) {
    if (!r->target)
        return 0;
    float clear[4];
    for (int i = 0; i < 4; i++)
        clear[i] = ((frame->clear_rgba >> (24 - 8 * i)) & 255) / 255.f;
    ID3D11DeviceContext_ClearRenderTargetView(r->context, r->target, clear);
    ID3D11DeviceContext1 *context = NULL;
    if (!(frame->clear_rgba & 255) &&
        SUCCEEDED(ID3D11DeviceContext_QueryInterface(r->context, &IID_ID3D11DeviceContext1, (void **)&context))) {
        const float green[4] = {0, 1, 0, 1};
        const D3D11_RECT spot = {0, 0, 8, 8};
        ID3D11DeviceContext1_ClearView(context, (ID3D11View *)r->target, green, &spot, 1);
        DROP(context);
    }
    if (r->chain && !(frame->flags & UI_PRESENT_OFFSCREEN))
        return SUCCEEDED(IDXGISwapChain_Present(r->chain, 1, 0));
    return 1;
}
void ui_renderer_prepare_overlay(UiRenderer *r) { (void)r; }
uint64_t ui_renderer_pending(UiRenderer *r, uint64_t token) { return 0; }
bool ui_renderer_read(UiRenderer *r, uint8_t *out, uint64_t len) {
    if (!r->buffer || len < 4ull * r->size.width_px * r->size.height_px)
        return false;
    D3D11_TEXTURE2D_DESC desc;
    ID3D11Texture2D_GetDesc(r->buffer, &desc);
    desc.BindFlags = 0;
    desc.Usage = D3D11_USAGE_STAGING;
    desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    ID3D11Texture2D *copy = NULL;
    if (FAILED(ID3D11Device_CreateTexture2D(r->device, &desc, NULL, &copy)))
        return false;
    ID3D11DeviceContext_CopyResource(r->context, (ID3D11Resource *)copy, (ID3D11Resource *)r->buffer);
    D3D11_MAPPED_SUBRESOURCE map;
    HRESULT hr = ID3D11DeviceContext_Map(r->context, (ID3D11Resource *)copy, 0, D3D11_MAP_READ, 0, &map);
    if (SUCCEEDED(hr)) {
        for (UINT y = 0; y < desc.Height; y++)
            memcpy(out + y * desc.Width * 4, (BYTE *)map.pData + y * map.RowPitch, desc.Width * 4);
        ID3D11DeviceContext_Unmap(r->context, (ID3D11Resource *)copy, 0);
    }
    DROP(copy);
    return SUCCEEDED(hr);
}
// The host test checks the real file request up to the renderer boundary.
unsigned picture_uploads;
bool ui_renderer_upload(UiRenderer *r, UiTextureKey key, const uint8_t *data, uint32_t w, uint32_t h, uint32_t stride,
                        uint32_t order) {
    if (key.kind == UI_IMAGE && key.id && key.id <= UI_MAX_IMAGES) return data && w == 1 && h == 1;
    if (key.kind != UI_IMAGE || key.id != (UI_IMAGE_PICTURE | 17u) || w != 32 || h != 32 ||
        stride != w * 4 || order != PixelOrder_Rgba8 || !data)
        return false;
    for (uint32_t i = 0; i < w * h; ++i) {
        if (data[i * 4 + 3] == 255) {
            ++picture_uploads;
            return true;
        }
    }
    return false;
}
void ui_renderer_release(UiRenderer *r, UiTextureKey key) {}
uint32_t ui_renderer_glass(UiRenderer *r, UiGlassTurn *turns, uint32_t capacity) { return 0; }
void ui_renderer_wait(UiRenderer *r) {}
void ui_renderer_info(UiRenderer *r, UiGpuInfo *info) {
    *info = (UiGpuInfo){.kind = UI_GPU_SOFTWARE, .name = "WARP", .backend = "D3D11"};
}
