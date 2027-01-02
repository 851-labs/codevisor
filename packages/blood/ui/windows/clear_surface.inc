// A surface that the desktop shows through where nothing is drawn. Included in surface.c.
//
// Frames that go straight to a window are opaque to Windows, whatever their alpha is. Only DirectComposition blends them
// with what is behind, and wgpu hands the frames of one window to it only by way of a panel of WinUI. This is such a
// panel, as far as wgpu asks of one: it takes the swap chain, and shows it on the window. The window has to be made with
// WS_EX_NOREDIRECTIONBITMAP, or what it has below its frames is opaque too.

// dcomp.h is for C++ alone. What isn't called here has a number in place of its type.
typedef struct Composer Composer;
typedef struct ComposedWindow ComposedWindow;
typedef struct ComposedVisual ComposedVisual;
struct Composer {
    const struct {
        void *query, *add_ref;
        ULONG(STDMETHODCALLTYPE *Release)(Composer *);
        HRESULT(STDMETHODCALLTYPE *Commit)(Composer *);
        void *slots_4_5[2];
        HRESULT(STDMETHODCALLTYPE *CreateTargetForHwnd)(Composer *, HWND, BOOL, ComposedWindow **);
        HRESULT(STDMETHODCALLTYPE *CreateVisual)(Composer *, ComposedVisual **);
    } *lpVtbl;
};
struct ComposedWindow {
    const struct {
        void *query, *add_ref;
        ULONG(STDMETHODCALLTYPE *Release)(ComposedWindow *);
        HRESULT(STDMETHODCALLTYPE *SetRoot)(ComposedWindow *, ComposedVisual *);
    } *lpVtbl;
};
struct ComposedVisual {
    const struct {
        void *query, *add_ref;
        ULONG(STDMETHODCALLTYPE *Release)(ComposedVisual *);
        void *slots_3_14[12];
        HRESULT(STDMETHODCALLTYPE *SetContent)(ComposedVisual *, IUnknown *);
    } *lpVtbl;
};
STDAPI DCompositionCreateDevice(IUnknown *dxgi, REFIID iid, void **out);
static const GUID composer_id = {0xC37EA93A, 0xE7AA, 0x450D, {0xB1, 0x6F, 0x97, 0x46, 0xCB, 0x04, 0x07, 0xF3}};

// ISwapChainPanelNative of Windows and of the Windows App SDK, which differ in their number alone.
static const GUID panel_ids[] = {{0xF92F19D2, 0x3ADE, 0x45A6, {0xA2, 0x0C, 0xF6, 0xF1, 0xEA, 0x90, 0x55, 0x4B}},
                                 {0x63AAD0B8, 0x7C24, 0x40FF, {0x85, 0xA8, 0x64, 0x0D, 0x94, 0x4C, 0xC3, 0x25}}};
typedef struct ClearSurface ClearSurface;
typedef struct {
    HRESULT(STDMETHODCALLTYPE *QueryInterface)(ClearSurface *, REFIID, void **);
    ULONG(STDMETHODCALLTYPE *AddRef)(ClearSurface *);
    ULONG(STDMETHODCALLTYPE *Release)(ClearSurface *);
    HRESULT(STDMETHODCALLTYPE *SetSwapChain)(ClearSurface *, IDXGISwapChain *);
} ClearSurfaceVtbl;
struct ClearSurface {
    const ClearSurfaceVtbl *lpVtbl;
    volatile LONG users;
    Composer *composer;
    ComposedWindow *window;
    ComposedVisual *visual;
};

static ULONG STDMETHODCALLTYPE clear_add_ref(ClearSurface *c) { return (ULONG)InterlockedIncrement(&c->users); }
static ULONG STDMETHODCALLTYPE clear_release(ClearSurface *c) {
    const LONG left = InterlockedDecrement(&c->users);
    if (left) return (ULONG)left;
    if (c->visual) c->visual->lpVtbl->Release(c->visual);
    if (c->window) c->window->lpVtbl->Release(c->window);
    if (c->composer) c->composer->lpVtbl->Release(c->composer);
    free(c);
    return 0;
}
static HRESULT STDMETHODCALLTYPE clear_query(ClearSurface *c, REFIID id, void **out) {
    if (!out) return E_POINTER;
    const bool is_ours = IsEqualGUID(id, &IID_IUnknown) || IsEqualGUID(id, &panel_ids[0]) || IsEqualGUID(id, &panel_ids[1]);
    *out = is_ours ? c : NULL;
    if (!is_ours) return E_NOINTERFACE;
    clear_add_ref(c);
    return S_OK;
}
static HRESULT STDMETHODCALLTYPE clear_set_swap_chain(ClearSurface *c, IDXGISwapChain *chain) {
    const HRESULT hr = c->visual->lpVtbl->SetContent(c->visual, (IUnknown *)chain);
    return FAILED(hr) ? hr : c->composer->lpVtbl->Commit(c->composer);
}
static ClearSurface *clear_surface_create(HWND hwnd) {
    static const ClearSurfaceVtbl calls = {clear_query, clear_add_ref, clear_release, clear_set_swap_chain};
    ClearSurface *c = calloc(1, sizeof *c);
    if (!c) return NULL;
    c->lpVtbl = &calls;
    c->users = 1;
    if (SUCCEEDED(DCompositionCreateDevice(NULL, &composer_id, (void **)&c->composer)) &&
        SUCCEEDED(c->composer->lpVtbl->CreateTargetForHwnd(c->composer, hwnd, TRUE, &c->window)) &&
        SUCCEEDED(c->composer->lpVtbl->CreateVisual(c->composer, &c->visual)) &&
        SUCCEEDED(c->window->lpVtbl->SetRoot(c->window, c->visual)))
        return c;
    clear_release(c);
    return NULL;
}
// Lets go of the last frame, also while wgpu still has the panel.
static void clear_surface_destroy(ClearSurface *c) {
    clear_set_swap_chain(c, NULL);
    clear_release(c);
}
