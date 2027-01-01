// Decode only the centre crop needed by the tile. WIC returns straight RGBA for the shared renderer.
#include "../ui_picture_cache.h"
#include "../ui_clips.h"
#include <wincodec.h>

static uint8_t *picture_cover(const char *source, uint32_t w, uint32_t h) {
    WCHAR path[2048];
    if (strncmp(source, "file:", 5) || !MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, source + 5, -1,
                                                          path, ARRAYSIZE(path)))
        return NULL;
    HRESULT initialized = CoInitializeEx(NULL, COINIT_MULTITHREADED);
    if (FAILED(initialized) && initialized != RPC_E_CHANGED_MODE) return NULL;
    IWICImagingFactory *factory = NULL;
    IWICBitmapDecoder *decoder = NULL;
    IWICBitmapFrameDecode *frame = NULL;
    IWICBitmapClipper *clip = NULL;
    IWICBitmapScaler *scale = NULL;
    IWICFormatConverter *rgba = NULL;
    uint8_t *out = NULL;
    UINT width, height;
    if (FAILED(CoCreateInstance(&CLSID_WICImagingFactory, NULL, CLSCTX_INPROC_SERVER, &IID_IWICImagingFactory,
                                (void **)&factory)) ||
        FAILED(IWICImagingFactory_CreateDecoderFromFilename(factory, path, NULL, GENERIC_READ,
                                                           WICDecodeMetadataCacheOnDemand, &decoder)) ||
        FAILED(IWICBitmapDecoder_GetFrame(decoder, 0, &frame)) ||
        FAILED(IWICBitmapFrameDecode_GetSize(frame, &width, &height)) ||
        !width || !height || (uint64_t)width * height > 100000000u)
        goto done;

    UINT cw = width, ch = height;
    if ((uint64_t)width * h > (uint64_t)height * w)
        cw = (UINT)((height * (uint64_t)w + h / 2) / h);
    else
        ch = (UINT)((width * (uint64_t)h + w / 2) / w);
    if (!cw) cw = 1;
    if (!ch) ch = 1;
    WICRect crop = {(width - cw) / 2, (height - ch) / 2, cw, ch};
    if (FAILED(IWICImagingFactory_CreateBitmapClipper(factory, &clip)) ||
        FAILED(IWICBitmapClipper_Initialize(clip, (IWICBitmapSource *)frame, &crop)) ||
        FAILED(IWICImagingFactory_CreateBitmapScaler(factory, &scale)) ||
        FAILED(IWICBitmapScaler_Initialize(scale, (IWICBitmapSource *)clip, w, h, WICBitmapInterpolationModeFant)) ||
        FAILED(IWICImagingFactory_CreateFormatConverter(factory, &rgba)) ||
        FAILED(IWICFormatConverter_Initialize(rgba, (IWICBitmapSource *)scale, &GUID_WICPixelFormat32bppRGBA,
                                              WICBitmapDitherTypeNone, NULL, 0, WICBitmapPaletteTypeCustom)))
        goto done;
    out = malloc(w * h * 4u);
    if (out && FAILED(IWICFormatConverter_CopyPixels(rgba, NULL, w * 4u, w * h * 4u, out))) {
        free(out);
        out = NULL;
    }
done:
    if (rgba) IWICFormatConverter_Release(rgba);
    if (scale) IWICBitmapScaler_Release(scale);
    if (clip) IWICBitmapClipper_Release(clip);
    if (frame) IWICBitmapFrameDecode_Release(frame);
    if (decoder) IWICBitmapDecoder_Release(decoder);
    if (factory) IWICImagingFactory_Release(factory);
    if (SUCCEEDED(initialized)) CoUninitialize();
    return out;
}

#include "../ui_picture_cache.inc"

static void picture_arrived(void *window) {
    PostMessageW((HWND)window, WM_UI_PICTURE, 0, 0);
}
