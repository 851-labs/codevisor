// Decodes pictures with what Windows has for it. The cache gets the middle of one, already in the size of its tile.
#include "../ui_picture_cache.h"
#include "../ui_clips.h"
#include "pictures_win.h"
#include <wincodec.h>
#include "held_pictures.inc"

enum { MOST_PIXELS = 100000000, PICTURE_PATH = 2048 };
static const uint8_t png_start[8] = {0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'};
bool is_png(const uint8_t *bytes, size_t size) { return size > sizeof png_start && !memcmp(bytes, png_start, sizeof png_start); }

typedef struct {
    HRESULT com;
    Held *held;
    IWICImagingFactory *factory;
    IWICStream *stream;
    IWICBitmapDecoder *decoder;
    IWICBitmapFrameDecode *frame;
    UINT w, h; // As it is stored.
    WICBitmapTransformOptions turn;
} Opened;

static void close_picture(Opened *o) {
    if (o->frame) IWICBitmapFrameDecode_Release(o->frame);
    if (o->decoder) IWICBitmapDecoder_Release(o->decoder);
    if (o->stream) IWICStream_Release(o->stream);
    if (o->factory) IWICImagingFactory_Release(o->factory);
    leave_held(o->held);
    if (SUCCEEDED(o->com)) CoUninitialize();
}
// A camera stores the picture as its sensor lies, and says beside it how it has to be turned.
static WICBitmapTransformOptions turn_of(IWICBitmapFrameDecode *frame) {
    static const WICBitmapTransformOptions turns[] = {
        [2] = WICBitmapTransformFlipHorizontal, [3] = WICBitmapTransformRotate180, [4] = WICBitmapTransformFlipVertical,
        [5] = WICBitmapTransformRotate270 | WICBitmapTransformFlipHorizontal, [6] = WICBitmapTransformRotate90,
        [7] = WICBitmapTransformRotate90 | WICBitmapTransformFlipHorizontal, [8] = WICBitmapTransformRotate270};
    IWICMetadataQueryReader *words = NULL;
    PROPVARIANT said = {0};
    WICBitmapTransformOptions turn = WICBitmapTransformRotate0;
    if (SUCCEEDED(IWICBitmapFrameDecode_GetMetadataQueryReader(frame, &words))) {
        if (SUCCEEDED(IWICMetadataQueryReader_GetMetadataByName(words, L"System.Photo.Orientation", &said)) && said.vt == VT_UI2 && said.uiVal < ARRAYSIZE(turns))
            turn = turns[said.uiVal];
        PropVariantClear(&said);
        IWICMetadataQueryReader_Release(words);
    }
    return turn;
}
static bool lies_on_its_side(const Opened *o) { return (o->turn & 3) == WICBitmapTransformRotate90 || (o->turn & 3) == WICBitmapTransformRotate270; }
static bool begin_picture(Opened *o) {
    *o = (Opened){.com = CoInitializeEx(NULL, COINIT_MULTITHREADED)};
    return (SUCCEEDED(o->com) || o->com == RPC_E_CHANGED_MODE) &&
           SUCCEEDED(CoCreateInstance(&CLSID_WICImagingFactory, NULL, CLSCTX_INPROC_SERVER, &IID_IWICImagingFactory, (void **)&o->factory));
}
static bool open_frame(Opened *o) {
    if (FAILED(IWICBitmapDecoder_GetFrame(o->decoder, 0, &o->frame)) || FAILED(IWICBitmapFrameDecode_GetSize(o->frame, &o->w, &o->h)) || !o->w || !o->h) return false;
    o->turn = turn_of(o->frame);
    return true;
}
// `bytes` have to stay until close_picture.
static bool open_bytes(Opened *o, const uint8_t *bytes, size_t size) {
    return size <= UINT32_MAX && SUCCEEDED(IWICImagingFactory_CreateStream(o->factory, &o->stream)) &&
           SUCCEEDED(IWICStream_InitializeFromMemory(o->stream, (BYTE *)bytes, (DWORD)size)) &&
           SUCCEEDED(IWICImagingFactory_CreateDecoderFromStream(o->factory, (IStream *)o->stream, NULL, WICDecodeMetadataCacheOnDemand, &o->decoder)) && open_frame(o);
}
// Always needs close_picture.
static bool open_picture(Opened *o, const char *source) {
    if (!begin_picture(o)) return false;
    if (!strncmp(source, "held:", 5)) return (o->held = use_held(picture_id(source))) && open_bytes(o, o->held->bytes, o->held->size);
    WCHAR path[PICTURE_PATH];
    return !strncmp(source, "file:", 5) && MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, source + 5, -1, path, ARRAYSIZE(path)) &&
           SUCCEEDED(IWICImagingFactory_CreateDecoderFromFilename(o->factory, path, NULL, GENERIC_READ, WICDecodeMetadataCacheOnDemand, &o->decoder)) && open_frame(o);
}
bool picture_size(const char *source, uint32_t *w, uint32_t *h) {
    Opened o;
    const bool is_open = open_picture(&o, source), lies = is_open && lies_on_its_side(&o);
    if (is_open) {
        *w = lies ? o.h : o.w;
        *h = lies ? o.w : o.h;
    }
    close_picture(&o);
    return is_open;
}
// Takes `from`, and gives it upright. Turning reads it in columns, so it has to be decoded whole before.
static IWICBitmapSource *upright(const Opened *o, IWICBitmapSource *from) {
    if (!from || o->turn == WICBitmapTransformRotate0) return from;
    IWICBitmap *whole = NULL;
    IWICBitmapFlipRotator *turned = NULL;
    const bool is_done = SUCCEEDED(IWICImagingFactory_CreateBitmapFromSource(o->factory, from, WICBitmapCacheOnLoad, &whole)) &&
                         SUCCEEDED(IWICImagingFactory_CreateBitmapFlipRotator(o->factory, &turned)) &&
                         SUCCEEDED(IWICBitmapFlipRotator_Initialize(turned, (IWICBitmapSource *)whole, o->turn));
    if (!is_done && turned) IWICBitmapFlipRotator_Release(turned);
    if (whole) IWICBitmap_Release(whole);
    IWICBitmapSource_Release(from);
    return is_done ? (IWICBitmapSource *)turned : NULL;
}
static IWICBitmapSource *whole_picture(const Opened *o) {
    if ((uint64_t)o->w * o->h > MOST_PIXELS) return NULL;
    IWICBitmapFrameDecode_AddRef(o->frame);
    return upright(o, (IWICBitmapSource *)o->frame);
}
// Takes `from`, and gives its pixels in `format`, four bytes each.
static uint8_t *pixels_of(const Opened *o, IWICBitmapSource *from, const WICPixelFormatGUID *format, UINT w, UINT h) {
    IWICFormatConverter *converted = NULL;
    uint8_t *out = NULL;
    if (from && SUCCEEDED(IWICImagingFactory_CreateFormatConverter(o->factory, &converted)) &&
        SUCCEEDED(IWICFormatConverter_Initialize(converted, from, format, WICBitmapDitherTypeNone, NULL, 0, WICBitmapPaletteTypeCustom)) &&
        (out = malloc((size_t)w * h * 4)) && FAILED(IWICFormatConverter_CopyPixels(converted, NULL, w * 4, w * h * 4, out))) {
        free(out);
        out = NULL;
    }
    if (converted) IWICFormatConverter_Release(converted);
    if (from) IWICBitmapSource_Release(from);
    return out;
}
// The middle of it, `w` by `h`.
static IWICBitmapSource *middle(const Opened *o, uint32_t w, uint32_t h) {
    UINT cw = o->w, ch = o->h;
    if ((uint64_t)cw * h > (uint64_t)ch * w) cw = (UINT)((ch * (uint64_t)w + h / 2) / h);
    else ch = (UINT)((cw * (uint64_t)h + w / 2) / w);
    if (!cw) cw = 1;
    if (!ch) ch = 1;
    const WICRect crop = {(INT)((o->w - cw) / 2), (INT)((o->h - ch) / 2), (INT)cw, (INT)ch};
    IWICBitmapClipper *clip = NULL;
    IWICBitmapScaler *scaled = NULL;
    const bool is_done = SUCCEEDED(IWICImagingFactory_CreateBitmapClipper(o->factory, &clip)) &&
                         SUCCEEDED(IWICBitmapClipper_Initialize(clip, (IWICBitmapSource *)o->frame, &crop)) &&
                         SUCCEEDED(IWICImagingFactory_CreateBitmapScaler(o->factory, &scaled)) &&
                         SUCCEEDED(IWICBitmapScaler_Initialize(scaled, (IWICBitmapSource *)clip, w, h, WICBitmapInterpolationModeFant));
    if (clip) IWICBitmapClipper_Release(clip);
    if (!is_done && scaled) IWICBitmapScaler_Release(scaled);
    return is_done ? (IWICBitmapSource *)scaled : NULL;
}
static uint8_t *picture_cover(const char *source, uint32_t w, uint32_t h) {
    Opened o;
    uint8_t *out = NULL;
    if (open_picture(&o, source) && (uint64_t)o.w * o.h <= MOST_PIXELS) {
        const bool lies = lies_on_its_side(&o);
        out = pixels_of(&o, upright(&o, middle(&o, lies ? h : w, lies ? w : h)), &GUID_WICPixelFormat32bppRGBA, w, h);
    }
    close_picture(&o);
    return out;
}

// ---- PNG and bitmaps, for what other apps give and take

// Takes `from`.
static uint8_t *png_of(const Opened *o, IWICBitmapSource *from, size_t *size) {
    IStream *to = NULL;
    IWICBitmapEncoder *encoder = NULL;
    IWICBitmapFrameEncode *frame = NULL;
    HGLOBAL memory = NULL;
    STATSTG about;
    uint8_t *out = NULL;
    const bool is_done = from && SUCCEEDED(CreateStreamOnHGlobal(NULL, TRUE, &to)) &&
                         SUCCEEDED(IWICImagingFactory_CreateEncoder(o->factory, &GUID_ContainerFormatPng, NULL, &encoder)) &&
                         SUCCEEDED(IWICBitmapEncoder_Initialize(encoder, to, WICBitmapEncoderNoCache)) &&
                         SUCCEEDED(IWICBitmapEncoder_CreateNewFrame(encoder, &frame, NULL)) && SUCCEEDED(IWICBitmapFrameEncode_Initialize(frame, NULL)) &&
                         SUCCEEDED(IWICBitmapFrameEncode_WriteSource(frame, from, NULL)) && SUCCEEDED(IWICBitmapFrameEncode_Commit(frame)) &&
                         SUCCEEDED(IWICBitmapEncoder_Commit(encoder)) && SUCCEEDED(IStream_Stat(to, &about, STATFLAG_NONAME)) && SUCCEEDED(GetHGlobalFromStream(to, &memory));
    if (is_done && (out = malloc((size_t)about.cbSize.QuadPart))) {
        memcpy(out, GlobalLock(memory), *size = (size_t)about.cbSize.QuadPart);
        GlobalUnlock(memory);
    }
    if (frame) IWICBitmapFrameEncode_Release(frame);
    if (encoder) IWICBitmapEncoder_Release(encoder);
    if (to) IStream_Release(to);
    if (from) IWICBitmapSource_Release(from);
    return out;
}
uint8_t *picture_png(const char *source, size_t *size) {
    Opened o;
    uint8_t *out = open_picture(&o, source) ? png_of(&o, whole_picture(&o), size) : NULL;
    close_picture(&o);
    return out;
}
// What stands between the head of a bitmap and its pixels.
static size_t bitmap_table(const BITMAPINFOHEADER *head) {
    const size_t colors = head->biClrUsed ? head->biClrUsed : head->biBitCount <= 8 ? (size_t)1 << head->biBitCount : 0;
    const size_t masks = head->biSize != sizeof *head ? 0 : head->biCompression == BI_BITFIELDS ? 3 : head->biCompression == 6 /* BI_ALPHABITFIELDS */ ? 4 : 0;
    return colors > 256 ? SIZE_MAX / 8 : (colors + masks) * 4;
}
uint8_t *picture_png_of_bitmap(const uint8_t *bitmap, size_t bytes, size_t *size) {
    BITMAPINFOHEADER head;
    if (bytes < sizeof head || bytes > UINT32_MAX - sizeof(BITMAPFILEHEADER)) return NULL;
    memcpy(&head, bitmap, sizeof head);
    const size_t before = head.biSize + bitmap_table(&head);
    if (head.biSize < sizeof head || before >= bytes) return NULL;
    // The head that a file has and the clipboard leaves out.
    const BITMAPFILEHEADER start = {.bfType = 0x4D42, .bfSize = (DWORD)(sizeof start + bytes), .bfOffBits = (DWORD)(sizeof start + before)};
    uint8_t *file = malloc(sizeof start + bytes), *out = NULL;
    if (!file) return NULL;
    memcpy(file, &start, sizeof start);
    memcpy(file + sizeof start, bitmap, bytes);
    Opened o;
    if (begin_picture(&o) && open_bytes(&o, file, sizeof start + bytes)) out = png_of(&o, whole_picture(&o), size);
    close_picture(&o);
    free(file);
    return out;
}
uint8_t *picture_bitmap(const char *source, size_t *size) {
    Opened o;
    uint8_t *pixels = NULL, *out = NULL;
    UINT w = 0, h = 0;
    if (open_picture(&o, source)) {
        const bool lies = lies_on_its_side(&o);
        w = lies ? o.h : o.w;
        h = lies ? o.w : o.h;
        pixels = pixels_of(&o, whole_picture(&o), &GUID_WICPixelFormat32bppPBGRA, w, h);
    }
    close_picture(&o);
    const BITMAPINFOHEADER head = {.biSize = sizeof head, .biWidth = (LONG)w, .biHeight = (LONG)h, .biPlanes = 1, .biBitCount = 32, .biCompression = BI_RGB, .biSizeImage = w * h * 4};
    if (pixels && (out = malloc(sizeof head + head.biSizeImage))) {
        memcpy(out, &head, sizeof head);
        *size = sizeof head + head.biSizeImage;
        for (UINT y = 0; y < h; y++) {
            const uint8_t *from = pixels + (size_t)(h - 1 - y) * w * 4;
            uint8_t *to = out + sizeof head + (size_t)y * w * 4;
            for (UINT x = 0; x < w * 4; x += 4) {
                const unsigned white = 255u - from[x + 3];
                for (int c = 0; c < 3; c++) to[x + c] = (uint8_t)(from[x + c] + white);
                to[x + 3] = 255;
            }
        }
    }
    free(pixels);
    return out;
}

#include "../ui_picture_cache.inc"

static void picture_arrived(void *window) {
    PostMessageW((HWND)window, WM_UI_PICTURE, 0, 0);
}
