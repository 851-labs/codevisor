#define COBJMACROS
#include <windows.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <stdint.h>

// The encoder owns the previous sample until the next change gives it a duration.
// All calls come from the client's drive thread.
// Media Foundation is optional on Windows N. Only load it when someone asks for a film.
typedef struct {
    HMODULE platform, writer;
    typeof(&MFStartup) startup;
    typeof(&MFShutdown) shutdown;
    typeof(&MFCreateMediaType) media_type;
    typeof(&MFCreateMemoryBuffer) memory_buffer;
    typeof(&MFCreateSample) sample;
    typeof(&MFCreateSinkWriterFromURL) sink;
} Encoder;

static void unload(Encoder *e) {
    if (e->writer)
        FreeLibrary(e->writer);
    if (e->platform)
        FreeLibrary(e->platform);
}

static bool load(Encoder *e) {
    e->platform = LoadLibraryExW(L"mfplat.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
    e->writer = LoadLibraryExW(L"mfreadwrite.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!e->platform || !e->writer)
        return false;
    e->startup = (typeof(e->startup))GetProcAddress(e->platform, "MFStartup");
    e->shutdown = (typeof(e->shutdown))GetProcAddress(e->platform, "MFShutdown");
    e->media_type = (typeof(e->media_type))GetProcAddress(e->platform, "MFCreateMediaType");
    e->memory_buffer = (typeof(e->memory_buffer))GetProcAddress(e->platform, "MFCreateMemoryBuffer");
    e->sample = (typeof(e->sample))GetProcAddress(e->platform, "MFCreateSample");
    e->sink = (typeof(e->sink))GetProcAddress(e->writer, "MFCreateSinkWriterFromURL");
    return e->startup && e->shutdown && e->media_type && e->memory_buffer && e->sample && e->sink;
}

enum Result { FINE, NO_ENCODER, NO_FILE, ENCODER_FAILED };
typedef struct {
    Encoder encoder;
    IMFSinkWriter *writer;
    DWORD stream, width, height, rate;
    HRESULT apartment;
    enum { EMPTY, PENDING } state;
    union {
        struct {
            IMFSample *sample;
            uint64_t frame;
        } pending;
    };
} Film;

static Film *film;

static void destroy(Film *f) {
    if (f->state == PENDING)
        IMFSample_Release(f->pending.sample);
    if (f->writer)
        IMFSinkWriter_Release(f->writer);
    f->encoder.shutdown();
    unload(&f->encoder);
    if (SUCCEEDED(f->apartment))
        CoUninitialize();
    free(f);
}

static HRESULT video_type(Film *f, IMFMediaType **out, const GUID *format) {
    HRESULT hr = f->encoder.media_type(out);
    IMFMediaType *t = *out;
    if (SUCCEEDED(hr))
        hr = IMFMediaType_SetGUID(t, &MF_MT_MAJOR_TYPE, &MFMediaType_Video);
    if (SUCCEEDED(hr))
        hr = IMFMediaType_SetGUID(t, &MF_MT_SUBTYPE, format);
    if (SUCCEEDED(hr))
        hr = IMFMediaType_SetUINT64(t, &MF_MT_FRAME_SIZE, ((uint64_t)f->width << 32) | f->height);
    if (SUCCEEDED(hr))
        hr = IMFMediaType_SetUINT64(t, &MF_MT_FRAME_RATE, ((uint64_t)f->rate << 32) | 1);
    if (SUCCEEDED(hr))
        hr = IMFMediaType_SetUINT64(t, &MF_MT_PIXEL_ASPECT_RATIO, (1ULL << 32) | 1);
    if (SUCCEEDED(hr))
        hr = IMFMediaType_SetUINT32(t, &MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    return hr;
}

static HRESULT begin(Film *f) {
    IMFMediaType *output = NULL, *input = NULL;
    HRESULT hr = video_type(f, &output, &MFVideoFormat_H264);
    if (SUCCEEDED(hr))
        hr = IMFMediaType_SetUINT32(output, &MF_MT_AVG_BITRATE, 8 * f->width * f->height);
    if (SUCCEEDED(hr))
        hr = IMFSinkWriter_AddStream(f->writer, output, &f->stream);
    if (SUCCEEDED(hr))
        hr = video_type(f, &input, &MFVideoFormat_RGB32);
    if (SUCCEEDED(hr))
        hr = IMFMediaType_SetUINT32(input, &MF_MT_DEFAULT_STRIDE, f->width * 4);
    if (SUCCEEDED(hr))
        hr = IMFSinkWriter_SetInputMediaType(f->writer, f->stream, input, NULL);
    if (SUCCEEDED(hr))
        hr = IMFSinkWriter_BeginWriting(f->writer);
    if (input)
        IMFMediaType_Release(input);
    if (output)
        IMFMediaType_Release(output);
    return hr;
}

uint64_t dev_tools_film_open(const uint8_t *path, uint64_t len, uint64_t width, uint64_t height, uint64_t rate) {
    if (film || !width || !height || !rate || rate > 240 || width > 8192 || height > 8192 || (width | height) & 1)
        return NO_ENCODER;
    if (!path || !len || len > INT_MAX || memchr(path, 0, len))
        return NO_FILE;
    WCHAR file[32768];
    int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)path, (int)len, file, 32767);
    if (!n)
        return NO_FILE;
    file[n] = 0;
    Film *f = calloc(1, sizeof(*f));
    if (!f)
        return NO_ENCODER;
    f->width = (DWORD)width;
    f->height = (DWORD)height;
    f->rate = (DWORD)rate;
    f->apartment = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
    if ((FAILED(f->apartment) && f->apartment != RPC_E_CHANGED_MODE) || !load(&f->encoder) ||
        FAILED(f->encoder.startup(MF_VERSION, MFSTARTUP_FULL))) {
        unload(&f->encoder);
        if (SUCCEEDED(f->apartment))
            CoUninitialize();
        free(f);
        return NO_ENCODER;
    }
    if (FAILED(f->encoder.sink(file, NULL, NULL, &f->writer))) {
        destroy(f);
        return NO_FILE;
    }
    if (FAILED(begin(f))) {
        destroy(f);
        return NO_ENCODER;
    }
    film = f;
    return FINE;
}

static HRESULT write_until(Film *f, uint64_t end) {
    if (f->state == EMPTY)
        return S_OK;
    if (end <= f->pending.frame || end > INT64_MAX / 10000000)
        return E_INVALIDARG;
    LONGLONG start = f->pending.frame * 10000000 / f->rate;
    LONGLONG duration = end * 10000000 / f->rate - start;
    IMFSample *sample = f->pending.sample;
    HRESULT hr = IMFSample_SetSampleTime(sample, start);
    if (SUCCEEDED(hr))
        hr = IMFSample_SetSampleDuration(sample, duration);
    if (SUCCEEDED(hr))
        hr = IMFSinkWriter_WriteSample(f->writer, f->stream, sample);
    IMFSample_Release(sample);
    f->state = EMPTY;
    return hr;
}

uint64_t dev_tools_film_add(const uint32_t *pixels, uint64_t count, uint64_t width, uint64_t frame) {
    Film *f = film;
    if (!f || !pixels || !width || frame > INT64_MAX / 10000000 || FAILED(write_until(f, frame)))
        return ENCODER_FAILED;
    DWORD bytes = 4 * f->width * f->height;
    IMFMediaBuffer *buffer = NULL;
    HRESULT hr = f->encoder.memory_buffer(bytes, &buffer);
    BYTE *base = NULL;
    if (SUCCEEDED(hr))
        hr = IMFMediaBuffer_Lock(buffer, &base, NULL, NULL);
    if (SUCCEEDED(hr)) {
        memset(base, 255, bytes);
        for (uint64_t y = 0; y < min(count / width, f->height); y++)
            memcpy(base + y * f->width * 4, pixels + y * width, min(width, f->width) * 4);
        hr = IMFMediaBuffer_Unlock(buffer);
    }
    if (SUCCEEDED(hr))
        hr = IMFMediaBuffer_SetCurrentLength(buffer, bytes);
    IMFSample *sample = NULL;
    if (SUCCEEDED(hr))
        hr = f->encoder.sample(&sample);
    if (SUCCEEDED(hr))
        hr = IMFSample_AddBuffer(sample, buffer);
    if (buffer)
        IMFMediaBuffer_Release(buffer);
    if (FAILED(hr)) {
        if (sample)
            IMFSample_Release(sample);
        return ENCODER_FAILED;
    }
    f->pending.sample = sample;
    f->pending.frame = frame;
    f->state = PENDING;
    return FINE;
}

uint64_t dev_tools_film_close(uint64_t end) {
    if (!film)
        return ENCODER_FAILED;
    Film *f = film;
    film = NULL;
    HRESULT hr = write_until(f, end);
    HRESULT done = IMFSinkWriter_Finalize(f->writer);
    destroy(f);
    return SUCCEEDED(hr) && SUCCEEDED(done) ? FINE : ENCODER_FAILED;
}
