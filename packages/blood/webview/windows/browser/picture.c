#define COBJMACROS
#include "picture.h"

#include <stdlib.h>
#include <windows.h>
#include <wincodec.h>

enum { LONGEST_SIDE = 8192, MOST_PIXELS = 16777216 };

static IWICBitmapSource *decode(IWICImagingFactory *factory, const void *png, size_t size) {
    IWICStream *stream = NULL;
    IWICBitmapDecoder *decoder = NULL;
    IWICBitmapFrameDecode *frame = NULL;
    IWICBitmapSource *picture = NULL;
    HRESULT result = IWICImagingFactory_CreateStream(factory, &stream);
    if (SUCCEEDED(result)) result = IWICStream_InitializeFromMemory(stream, (BYTE *)png, (DWORD)size);
    if (SUCCEEDED(result)) result = IWICImagingFactory_CreateDecoderFromStream(factory, (IStream *)stream, NULL, WICDecodeMetadataCacheOnDemand, &decoder);
    if (SUCCEEDED(result)) result = IWICBitmapDecoder_GetFrame(decoder, 0, &frame);
    if (SUCCEEDED(result)) WICConvertBitmapSource(&GUID_WICPixelFormat32bppPRGBA, (IWICBitmapSource *)frame, &picture);
    if (frame) IWICBitmapFrameDecode_Release(frame);
    if (decoder) IWICBitmapDecoder_Release(decoder);
    if (stream) IWICStream_Release(stream);
    return picture;
}
uint8_t *read_png(const void *png, size_t size, uint32_t *width, uint32_t *height) {
    IWICImagingFactory *factory = NULL;
    uint8_t *pixels = NULL;
    const HRESULT joined = CoInitializeEx(NULL, COINIT_MULTITHREADED);
    CoCreateInstance(&CLSID_WICImagingFactory, NULL, CLSCTX_INPROC_SERVER, &IID_IWICImagingFactory, (void **)&factory);
    IWICBitmapSource *picture = factory ? decode(factory, png, size) : NULL;
    UINT w = 0, h = 0;
    if (picture) IWICBitmapSource_GetSize(picture, &w, &h);
    if (w && h && w <= LONGEST_SIDE && h <= LONGEST_SIDE && w * h <= MOST_PIXELS && (pixels = malloc((size_t)w * h * 4)) &&
        FAILED(IWICBitmapSource_CopyPixels(picture, NULL, w * 4, w * h * 4, pixels))) {
        free(pixels);
        pixels = NULL;
    }
    if (picture) IWICBitmapSource_Release(picture);
    if (factory) IWICImagingFactory_Release(factory);
    if (SUCCEEDED(joined)) CoUninitialize();
    *width = w;
    *height = h;
    return pixels;
}
