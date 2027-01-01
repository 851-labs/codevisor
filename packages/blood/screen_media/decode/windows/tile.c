#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mftransform.h>
#include <mferror.h>
#include "../pixels.h"

typedef struct {
    IMFTransform *decoder;
    GUID codec;
    DWORD width, height, stride;
    LONGLONG pts;
} Tile;

bool cv_tile_byte_stream(void) { return true; }

bool cv_tile_hardware(uint64_t handle) { (void)handle; return false; }

void cv_tile_close(uint64_t handle) {
    Tile *t = (Tile *)(uintptr_t)handle;
    if (!t) return;
    if (t->decoder) IMFTransform_Release(t->decoder);
    free(t);
    MFShutdown();
    CoUninitialize();
}

uint64_t cv_tile_open(bool avc) {
    if (FAILED(CoInitializeEx(NULL, COINIT_MULTITHREADED))) return 0;
    if (FAILED(MFStartup(MF_VERSION, MFSTARTUP_LITE))) { CoUninitialize(); return 0; }
    Tile *t = calloc(1, sizeof *t);
    if (!t) { MFShutdown(); CoUninitialize(); return 0; }
    t->codec = avc ? MFVideoFormat_H264 : MFVideoFormat_HEVC;
    MFT_REGISTER_TYPE_INFO input = {MFMediaType_Video, t->codec};
    IMFActivate **choices = NULL;
    UINT32 count = 0;
    if (SUCCEEDED(MFTEnumEx(MFT_CATEGORY_VIDEO_DECODER, MFT_ENUM_FLAG_SYNCMFT | MFT_ENUM_FLAG_SORTANDFILTER,
                            &input, NULL, &choices, &count))) {
        for (UINT32 i = 0; i < count; ++i) {
            if (!t->decoder) IMFActivate_ActivateObject(choices[i], &IID_IMFTransform, (void **)&t->decoder);
            IMFActivate_Release(choices[i]);
        }
        CoTaskMemFree(choices);
    }
    if (!t->decoder) { cv_tile_close((uintptr_t)t); return 0; }
    IMFAttributes *attrs = NULL;
    if (SUCCEEDED(IMFTransform_GetAttributes(t->decoder, &attrs))) {
        IMFAttributes_SetUINT32(attrs, &MF_LOW_LATENCY, TRUE);
        IMFAttributes_Release(attrs);
    }
    return (uintptr_t)t;
}

static bool output_type(Tile *t) {
    for (DWORD i = 0; ; ++i) {
        IMFMediaType *type = NULL;
        if (FAILED(IMFTransform_GetOutputAvailableType(t->decoder, 0, i, &type))) return false;
        GUID format;
        UINT64 size;
        UINT32 stride = t->width;
        IMFMediaType_GetUINT32(type, &MF_MT_DEFAULT_STRIDE, &stride);
        bool ok = SUCCEEDED(IMFMediaType_GetGUID(type, &MF_MT_SUBTYPE, &format)) &&
            IsEqualGUID(&format, &MFVideoFormat_NV12) &&
            SUCCEEDED(IMFMediaType_GetUINT64(type, &MF_MT_FRAME_SIZE, &size)) &&
            size == (((uint64_t)t->width << 32) | t->height) && stride >= t->width && stride <= 65536 &&
            SUCCEEDED(IMFTransform_SetOutputType(t->decoder, 0, type, 0));
        IMFMediaType_Release(type);
        if (ok) { t->stride = stride; return true; }
    }
}

static bool configure(Tile *t, DWORD width, DWORD height) {
    IMFMediaType *type = NULL;
    if (FAILED(MFCreateMediaType(&type))) return false;
    bool ok = SUCCEEDED(IMFMediaType_SetGUID(type, &MF_MT_MAJOR_TYPE, &MFMediaType_Video)) &&
        SUCCEEDED(IMFMediaType_SetGUID(type, &MF_MT_SUBTYPE, &t->codec)) &&
        SUCCEEDED(IMFMediaType_SetUINT64(type, &MF_MT_FRAME_SIZE, ((uint64_t)width << 32) | height)) &&
        SUCCEEDED(IMFMediaType_SetUINT64(type, &MF_MT_FRAME_RATE, (60ULL << 32) | 1)) &&
        SUCCEEDED(IMFMediaType_SetUINT32(type, &MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive)) &&
        SUCCEEDED(IMFTransform_SetInputType(t->decoder, 0, type, 0));
    IMFMediaType_Release(type);
    if (!ok) return false;
    t->width = width;
    t->height = height;
    return output_type(t) &&
        SUCCEEDED(IMFTransform_ProcessMessage(t->decoder, MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)) &&
        SUCCEEDED(IMFTransform_ProcessMessage(t->decoder, MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0));
}

static IMFSample *sample(DWORD size, DWORD alignment, const uint8_t *bytes) {
    IMFMediaBuffer *buffer = NULL;
    IMFSample *s = NULL;
    BYTE *data;
    if (FAILED(MFCreateAlignedMemoryBuffer(size, alignment, &buffer))) return NULL;
    if (bytes) {
        if (FAILED(IMFMediaBuffer_Lock(buffer, &data, NULL, NULL))) goto end;
        memcpy(data, bytes, size);
        IMFMediaBuffer_Unlock(buffer);
        if (FAILED(IMFMediaBuffer_SetCurrentLength(buffer, size))) goto end;
    }
    if (SUCCEEDED(MFCreateSample(&s)) && FAILED(IMFSample_AddBuffer(s, buffer))) {
        IMFSample_Release(s);
        s = NULL;
    }
end:
    IMFMediaBuffer_Release(buffer);
    return s;
}

static uint8_t clip(int value) { return value < 0 ? 0 : value > 255 ? 255 : value; }

static bool pixels(Tile *t, IMFSample *s, uint8_t *out) {
    IMFMediaBuffer *buffer = NULL;
    if (FAILED(IMFSample_ConvertToContiguousBuffer(s, &buffer))) return false;
    BYTE *p;
    DWORD length;
    bool ok = false;
    if (SUCCEEDED(IMFMediaBuffer_Lock(buffer, &p, NULL, &length))) {
        DWORD plane = t->stride * t->height;
        ok = length >= plane + plane / 2;
        if (ok) for (DWORD y = 0; y < t->height; ++y) {
            const BYTE *uv = p + plane + (y / 2) * t->stride;
            for (DWORD x = 0; x < t->width; ++x) {
                int l = 298 * (p[y * t->stride + x] - 16) + 128;
                int u = uv[x & ~1u] - 128, v = uv[x | 1u] - 128;
                *out++ = clip((l + 459 * v) >> 8);
                *out++ = clip((l - 55 * u - 136 * v) >> 8);
                *out++ = clip((l + 541 * u) >> 8);
                *out++ = 255;
            }
        }
        IMFMediaBuffer_Unlock(buffer);
    }
    IMFMediaBuffer_Release(buffer);
    return ok;
}

static bool decode(Tile *t, const uint8_t *bytes, uint64_t n, uint64_t w, uint64_t h, uint8_t *out) {
    if (!t->width && !configure(t, (DWORD)w, (DWORD)h)) return false;
    if (t->width != w || t->height != h) return false;
    IMFSample *in = sample((DWORD)n, 0, bytes);
    if (!in) return false;
    IMFSample_SetSampleTime(in, t->pts);
    IMFSample_SetSampleDuration(in, 166667);
    t->pts += 166667;
    HRESULT hr = IMFTransform_ProcessInput(t->decoder, 0, in, 0);
    IMFSample_Release(in);
    if (FAILED(hr)) return false;
    int attempts = 2; // A format change followed by the picture.
    for (int attempt = 0; attempt < attempts; ++attempt) {
        MFT_OUTPUT_STREAM_INFO info;
        if (FAILED(IMFTransform_GetOutputStreamInfo(t->decoder, 0, &info))) return false;
        MFT_OUTPUT_DATA_BUFFER result = {0};
        if (!(info.dwFlags & MFT_OUTPUT_STREAM_PROVIDES_SAMPLES)) {
            result.pSample = sample(info.cbSize, info.cbAlignment ? info.cbAlignment - 1 : 0, NULL);
            if (!result.pSample) return false;
        }
        DWORD status;
        hr = IMFTransform_ProcessOutput(t->decoder, 0, 1, &result, &status);
        bool ok = SUCCEEDED(hr) && result.pSample && pixels(t, result.pSample, out);
        if (result.pSample) IMFSample_Release(result.pSample);
        if (result.pEvents) IMFCollection_Release(result.pEvents);
        // The Windows H.264 MFT can report NEED_MORE_INPUT just before its
        // initial stream change. Ask once more without resubmitting the frame.
        if (attempt == 0 && hr == MF_E_TRANSFORM_NEED_MORE_INPUT &&
            IsEqualGUID(&t->codec, &MFVideoFormat_H264)) {
            ++attempts;
            continue;
        }
        if (hr != MF_E_TRANSFORM_STREAM_CHANGE || !output_type(t)) return ok;
    }
    return false;
}

uint64_t cv_tile_decode(uint64_t handle, const uint8_t *bytes, uint64_t n, uint64_t w, uint64_t h) {
    Tile *t = (Tile *)(uintptr_t)handle;
    if (!t || !n || n > 33554432 || !w || !h || (w | h) & 1 || w > 16384 || h > 16384) return 0;
    Image *image = image_new(w, h);
    if (image && !decode(t, bytes, n, w, h, image->rgba)) { free(image); image = NULL; }
    return (uintptr_t)image;
}
