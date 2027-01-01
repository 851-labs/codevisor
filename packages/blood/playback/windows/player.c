#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <math.h>
#include <oleauto.h>
#include <shlwapi.h>
#include <d3d11.h>
#include <d3d10.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfmediaengine.h>

typedef struct {
    IMFMediaEngineNotify iface;
    LONG refs;
    LONG error;
} Notify;

static ULONG STDMETHODCALLTYPE retain(IMFMediaEngineNotify *self) {
    return InterlockedIncrement(&((Notify *)self)->refs);
}
static ULONG STDMETHODCALLTYPE release(IMFMediaEngineNotify *self) {
    ULONG refs = InterlockedDecrement(&((Notify *)self)->refs);
    if (!refs) free(self);
    return refs;
}
static HRESULT STDMETHODCALLTYPE query(IMFMediaEngineNotify *self, REFIID id, void **out) {
    if (!out) return E_POINTER;
    *out = NULL;
    if (!IsEqualIID(id, &IID_IUnknown) && !IsEqualIID(id, &IID_IMFMediaEngineNotify)) return E_NOINTERFACE;
    retain(self);
    *out = self;
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE event(IMFMediaEngineNotify *self, DWORD code, DWORD_PTR arg, DWORD detail) {
    (void)detail;
    if (code == MF_MEDIA_ENGINE_EVENT_NOTIFYSTABLESTATE) SetEvent((HANDLE)arg);
    if (code == MF_MEDIA_ENGINE_EVENT_ERROR) InterlockedExchange(&((Notify *)self)->error, 1);
    return S_OK;
}
static IMFMediaEngineNotifyVtbl callbacks = { query, retain, release, event };

typedef struct {
    HMODULE platform;
    typeof(&MFShutdown) shutdown;
    HRESULT com;
    Notify *notify;
    IMFMediaEngine *engine;
    ID3D11Device *device;
    ID3D11DeviceContext *context;
    ID3D11Texture2D *image, *staging;
    DWORD w, h;
} Player;

static void clear(Player *p) {
    if (p->image) ID3D11Texture2D_Release(p->image);
    if (p->staging) ID3D11Texture2D_Release(p->staging);
    p->image = p->staging = NULL;
}
void cv_movie_close(uint64_t handle) {
    Player *p = (Player *)(uintptr_t)handle;
    if (!p) return;
    if (p->engine) {
        IMFMediaEngine_Shutdown(p->engine);
        IMFMediaEngine_Release(p->engine);
    }
    clear(p);
    if (p->context) ID3D11DeviceContext_Release(p->context);
    if (p->device) ID3D11Device_Release(p->device);
    if (p->notify) release(&p->notify->iface);
    if (p->shutdown) p->shutdown();
    if (p->platform) FreeLibrary(p->platform);
    if (SUCCEEDED(p->com)) CoUninitialize();
    free(p);
}
static BSTR file_url(const uint8_t *s, uint64_t len) {
    if (!len || len > 131072 || memchr(s, 0, len)) return NULL;
    WCHAR *path = calloc(32768, sizeof(WCHAR)), *absolute = calloc(32768, sizeof(WCHAR));
    DWORD room = 98304;
    WCHAR *url = calloc(room, sizeof(WCHAR));
    BSTR text = NULL;
    if (path && absolute && url && MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)s, (int)len, path, 32767)) {
        DWORD n = 0;
        if (!wcsncmp(path, L"http://127.0.0.1:", 17)) text = SysAllocString(path);
        else n = GetFullPathNameW(path, 32768, absolute, NULL);
        if (n && n < 32768 && UrlCreateFromPathW(absolute, url, &room, 0) == S_OK) text = SysAllocString(url);
    }
    free(path);
    free(absolute);
    free(url);
    return text;
}
static HRESULT create(Player *p, IMFAttributes *attrs, IMFDXGIDeviceManager *manager, UINT token, IMFMediaEngineClassFactory *factory) {
    UINT flags = D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT;
    HRESULT hr = D3D11CreateDevice(NULL, D3D_DRIVER_TYPE_HARDWARE, NULL, flags, NULL, 0, D3D11_SDK_VERSION, &p->device, NULL, &p->context);
    if (FAILED(hr)) hr = D3D11CreateDevice(NULL, D3D_DRIVER_TYPE_WARP, NULL, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
        NULL, 0, D3D11_SDK_VERSION, &p->device, NULL, &p->context);
    if (FAILED(hr)) return hr;
    ID3D10Multithread *threads = NULL;
    hr = ID3D11DeviceContext_QueryInterface(p->context, &IID_ID3D10Multithread, (void **)&threads);
    if (FAILED(hr)) return hr;
    ID3D10Multithread_SetMultithreadProtected(threads, TRUE);
    ID3D10Multithread_Release(threads);
    hr = IMFDXGIDeviceManager_ResetDevice(manager, (IUnknown *)p->device, token);
    if (FAILED(hr)) return hr;
    hr = IMFAttributes_SetUnknown(attrs, &MF_MEDIA_ENGINE_CALLBACK, (IUnknown *)&p->notify->iface);
    if (SUCCEEDED(hr)) hr = IMFAttributes_SetUnknown(attrs, &MF_MEDIA_ENGINE_DXGI_MANAGER, (IUnknown *)manager);
    if (SUCCEEDED(hr)) hr = IMFAttributes_SetUINT32(attrs, &MF_MEDIA_ENGINE_VIDEO_OUTPUT_FORMAT, DXGI_FORMAT_B8G8R8A8_UNORM);
    if (SUCCEEDED(hr)) hr = IMFMediaEngineClassFactory_CreateInstance(factory, 0, attrs, &p->engine);
    return hr;
}
uint64_t cv_movie_open(const uint8_t *bytes, uint64_t len) {
    BSTR url = file_url(bytes, len);
    if (!url) return 0;
    Player *p = calloc(1, sizeof *p);
    if (!p) { SysFreeString(url); return 0; }
    p->com = CoInitializeEx(NULL, COINIT_MULTITHREADED);
    IMFAttributes *attrs = NULL;
    IMFDXGIDeviceManager *manager = NULL;
    IMFMediaEngineClassFactory *factory = NULL;
    UINT token = 0;
    HRESULT hr = E_FAIL;
    p->platform = LoadLibraryExW(L"mfplat.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!p->platform) goto done;
#define LOAD(name) typeof(&name) fn_##name = (typeof(&name))GetProcAddress(p->platform, #name); if (!fn_##name) goto done
    LOAD(MFStartup);
    LOAD(MFShutdown);
    LOAD(MFCreateAttributes);
    LOAD(MFCreateDXGIDeviceManager);
#undef LOAD
    if (FAILED(fn_MFStartup(MF_VERSION, MFSTARTUP_FULL))) goto done;
    p->shutdown = fn_MFShutdown;
    p->notify = calloc(1, sizeof(Notify));
    if (!p->notify) goto done;
    p->notify->iface.lpVtbl = &callbacks;
    p->notify->refs = 1;
    hr = fn_MFCreateAttributes(&attrs, 3);
    if (SUCCEEDED(hr)) hr = fn_MFCreateDXGIDeviceManager(&token, &manager);
    if (SUCCEEDED(hr)) hr = CoCreateInstance(&CLSID_MFMediaEngineClassFactory, NULL, CLSCTX_INPROC_SERVER,
        &IID_IMFMediaEngineClassFactory, (void **)&factory);
    if (SUCCEEDED(hr)) hr = create(p, attrs, manager, token, factory);
    if (SUCCEEDED(hr)) hr = IMFMediaEngine_SetSource(p->engine, url);
done:
    SysFreeString(url);
    if (attrs) IMFAttributes_Release(attrs);
    if (manager) IMFDXGIDeviceManager_Release(manager);
    if (factory) IMFMediaEngineClassFactory_Release(factory);
    if (FAILED(hr)) { cv_movie_close((uintptr_t)p); return 0; }
    return (uintptr_t)p;
}
static Player *at(uint64_t handle) { return (Player *)(uintptr_t)handle; }
void cv_movie_play(uint64_t h, bool play) {
    IMFMediaEngine *e = at(h)->engine;
    HRESULT hr = play ? IMFMediaEngine_Play(e) : IMFMediaEngine_Pause(e);
    if (FAILED(hr)) InterlockedExchange(&at(h)->notify->error, 1);
}
void cv_movie_mute(uint64_t h, bool mute) { IMFMediaEngine_SetMuted(at(h)->engine, mute); }
void cv_movie_seek(uint64_t h, double seconds) { IMFMediaEngine_SetCurrentTime(at(h)->engine, seconds); }
bool cv_movie_step(uint64_t h, bool forward) {
    IMFMediaEngineEx *extended = NULL;
    if (FAILED(IMFMediaEngine_QueryInterface(at(h)->engine, &IID_IMFMediaEngineEx, (void **)&extended))) return false;
    HRESULT result = IMFMediaEngineEx_FrameStep(extended, forward);
    IMFMediaEngineEx_Release(extended);
    return SUCCEEDED(result);
}
uint64_t cv_movie_status(uint64_t h, double *values, uint64_t count) {
    Player *p = at(h);
    if (count < 4 || InterlockedCompareExchange(&p->notify->error, 0, 0)) return 2;
    IMFMediaEngine *e = p->engine;
    if (IMFMediaEngine_GetReadyState(e) < MF_MEDIA_ENGINE_READY_HAVE_METADATA) return 0;
    double duration = IMFMediaEngine_GetDuration(e);
    values[1] = isfinite(duration) && duration > 0 ? duration : 0;
    double t = IMFMediaEngine_GetCurrentTime(e);
    values[0] = IMFMediaEngine_IsEnded(e) ? values[1] : (isfinite(t) && t > 0 ? t : 0);
    DWORD w = 0, height = 0;
    if (SUCCEEDED(IMFMediaEngine_GetNativeVideoSize(e, &w, &height))) {
        values[2] = w;
        values[3] = height;
    }
    return IMFMediaEngine_IsSeeking(e) ? 5 : 1;
}
static bool surfaces(Player *p, DWORD w, DWORD h) {
    if (p->image && p->staging && p->w == w && p->h == h) return true;
    clear(p);
    if (!w || !h || w > 8192 || h > 8192 || w * h > 16777216) return false;
    p->w = w;
    p->h = h;
    D3D11_TEXTURE2D_DESC d = { .Width=w, .Height=h, .MipLevels=1, .ArraySize=1, .Format=DXGI_FORMAT_B8G8R8A8_UNORM,
        .SampleDesc={1,0}, .Usage=D3D11_USAGE_DEFAULT, .BindFlags=D3D11_BIND_RENDER_TARGET };
    if (FAILED(ID3D11Device_CreateTexture2D(p->device, &d, NULL, &p->image))) return false;
    d.Usage = D3D11_USAGE_STAGING;
    d.BindFlags = 0;
    d.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    return SUCCEEDED(ID3D11Device_CreateTexture2D(p->device, &d, NULL, &p->staging));
}
uint64_t cv_movie_take_frame(uint64_t h) {
    Player *p = at(h);
    LONGLONG timestamp;
    if (!IMFMediaEngine_HasVideo(p->engine) || IMFMediaEngine_OnVideoStreamTick(p->engine, &timestamp) != S_OK) return 0;
    DWORD w, height;
    if (FAILED(IMFMediaEngine_GetNativeVideoSize(p->engine, &w, &height)) || !surfaces(p, w, height)) goto failed;
    RECT dest = {0, 0, (LONG)w, (LONG)height};
    MFVideoNormalizedRect src = {0,0,1,1};
    MFARGB bg = {0,0,0,255};
    if (FAILED(IMFMediaEngine_TransferVideoFrame(p->engine, (IUnknown *)p->image, &src, &dest, &bg))) goto failed;
    ID3D11DeviceContext_CopyResource(p->context, (ID3D11Resource *)p->staging, (ID3D11Resource *)p->image);
    return h;
failed:
    InterlockedExchange(&p->notify->error, 1);
    return 0;
}
uint64_t cv_movie_size(uint64_t f) { return ((uint64_t)at(f)->w << 32) | at(f)->h; }
uint64_t cv_movie_pixels(uint64_t f, uint8_t *out, uint64_t n) {
    Player *p = at(f);
    D3D11_MAPPED_SUBRESOURCE map;
    if (n != 4ull * p->w * p->h || FAILED(ID3D11DeviceContext_Map(p->context,
        (ID3D11Resource *)p->staging, 0, D3D11_MAP_READ, 0, &map))) return 0;
    for (DWORD i = 0; i < p->h; i++) memcpy(out + i * p->w * 4, (uint8_t *)map.pData + i * map.RowPitch, p->w * 4);
    ID3D11DeviceContext_Unmap(p->context, (ID3D11Resource *)p->staging, 0);
    return 1;
}
void cv_movie_release_frame(uint64_t f) { (void)f; }
