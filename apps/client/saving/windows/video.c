#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include "../linux/fitted.h"
#include <mfapi.h>
#include <mfidl.h>
#include <mfobjects.h>
#include <mfreadwrite.h>

typedef struct {
    HMODULE platform, reading;
    HRESULT com, started;
    typeof(&MFStartup) start;
    typeof(&MFShutdown) stop;
    typeof(&MFCreateAttributes) attributes;
    typeof(&MFCreateMediaType) type;
    typeof(&MFCreateSourceReaderFromURL) open;
} Media;

static const DWORD video = (DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM;
enum { Samples = 400 };

static void leave(Media *m) {
    if (SUCCEEDED(m->started)) m->stop();
    if (m->reading) FreeLibrary(m->reading);
    if (m->platform) FreeLibrary(m->platform);
    if (SUCCEEDED(m->com)) CoUninitialize();
}
static bool enter(Media *m) {
    *m = (Media){.started = E_FAIL};
    m->com = CoInitializeEx(NULL, COINIT_MULTITHREADED);
    m->platform = LoadLibraryW(L"mfplat.dll");
    m->reading = LoadLibraryW(L"mfreadwrite.dll");
    if (!m->platform || !m->reading) return false;
    m->start = (typeof(m->start))(void *)GetProcAddress(m->platform, "MFStartup");
    m->stop = (typeof(m->stop))(void *)GetProcAddress(m->platform, "MFShutdown");
    m->attributes = (typeof(m->attributes))(void *)GetProcAddress(m->platform, "MFCreateAttributes");
    m->type = (typeof(m->type))(void *)GetProcAddress(m->platform, "MFCreateMediaType");
    m->open = (typeof(m->open))(void *)GetProcAddress(m->reading, "MFCreateSourceReaderFromURL");
    if (!m->start || !m->stop || !m->attributes || !m->type || !m->open) return false;
    m->started = m->start(MF_VERSION, MFSTARTUP_LITE);
    return SUCCEEDED(m->started);
}
static WCHAR *wide(const uint8_t *bytes, uint64_t count) {
    if (!count || count > 131072 || memchr(bytes, 0, count)) return NULL;
    WCHAR *s = calloc(count + 1, sizeof *s);
    if (s && MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)bytes, (int)count, s, (int)count)) return s;
    free(s);
    return NULL;
}
static IMFSourceReader *reader_of(const Media *m, const WCHAR *path) {
    IMFAttributes *how = NULL;
    IMFSourceReader *reader = NULL;
    IMFMediaType *wanted = NULL;
    HRESULT hr = m->attributes(&how, 1);
    if (SUCCEEDED(hr)) hr = IMFAttributes_SetUINT32(how, &MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, TRUE);
    if (SUCCEEDED(hr)) hr = m->open(path, how, &reader);
    if (SUCCEEDED(hr)) hr = IMFSourceReader_SetStreamSelection(reader, (DWORD)MF_SOURCE_READER_ALL_STREAMS, FALSE);
    if (SUCCEEDED(hr)) hr = IMFSourceReader_SetStreamSelection(reader, video, TRUE);
    if (SUCCEEDED(hr)) hr = m->type(&wanted);
    if (SUCCEEDED(hr)) hr = IMFMediaType_SetGUID(wanted, &MF_MT_MAJOR_TYPE, &MFMediaType_Video);
    if (SUCCEEDED(hr)) hr = IMFMediaType_SetGUID(wanted, &MF_MT_SUBTYPE, &MFVideoFormat_RGB32);
    if (SUCCEEDED(hr)) hr = IMFSourceReader_SetCurrentMediaType(reader, video, NULL, wanted);
    if (wanted) IMFMediaType_Release(wanted);
    if (how) IMFAttributes_Release(how);
    if (SUCCEEDED(hr)) return reader;
    if (reader) IMFSourceReader_Release(reader);
    return NULL;
}
static IMFSample *first_sample(IMFSourceReader *reader) {
    for (int i = 0; i < Samples; ++i) {
        IMFSample *sample = NULL;
        DWORD flags = 0;
        HRESULT hr = IMFSourceReader_ReadSample(reader, video, 0, NULL, &flags, NULL, &sample);
        if (sample) return sample;
        if (FAILED(hr) || flags & (MF_SOURCE_READERF_ERROR | MF_SOURCE_READERF_ENDOFSTREAM)) return NULL;
    }
    return NULL;
}
static uint32_t turns_of(IMFSourceReader *reader) {
    IMFMediaType *native = NULL;
    UINT32 degrees = 0;
    if (FAILED(IMFSourceReader_GetNativeMediaType(reader, video, 0, &native))) return 0;
    if (FAILED(IMFMediaType_GetUINT32(native, &MF_MT_VIDEO_ROTATION, &degrees))) degrees = 0;
    IMFMediaType_Release(native);
    return degrees / 90 % 4;
}
static RECT shown_part(IMFMediaType *shape, const Frame *frame) {
    const RECT whole = {0, 0, (LONG)frame->w, (LONG)frame->h};
    MFVideoArea area = {0};
    UINT32 length = 0;
    HRESULT hr = IMFMediaType_GetBlob(shape, &MF_MT_MINIMUM_DISPLAY_APERTURE, (UINT8 *)&area, sizeof area, &length);
    if (FAILED(hr) || length != sizeof area) return whole;
    const LONG left = area.OffsetX.value, top = area.OffsetY.value;
    const RECT part = {left, top, left + area.Area.cx, top + area.Area.cy};
    const bool fits = left >= 0 && top >= 0 && left < part.right && top < part.bottom
        && part.right <= whole.right && part.bottom <= whole.bottom;
    return fits ? part : whole;
}
static uint64_t fitted_part(Frame frame, RECT part, uint32_t side) {
    frame.top += frame.pitch * part.top + (int64_t)part.left * 4;
    frame.w = (uint32_t)(part.right - part.left);
    frame.h = (uint32_t)(part.bottom - part.top);
    return fitted(&frame, side);
}
static uint64_t picture_in(IMFMediaBuffer *buffer, Frame frame, RECT part, uint32_t side) {
    IMF2DBuffer *flat = NULL;
    BYTE *top = NULL;
    LONG pitch = 0;
    uint64_t handle = 0;
    if (SUCCEEDED(IMFMediaBuffer_QueryInterface(buffer, &IID_IMF2DBuffer, (void **)&flat))) {
        if (SUCCEEDED(IMF2DBuffer_Lock2D(flat, &top, &pitch))) {
            frame.top = top;
            frame.pitch = pitch;
            handle = fitted_part(frame, part, side);
            IMF2DBuffer_Unlock2D(flat);
        }
        IMF2DBuffer_Release(flat);
        return handle;
    }
    DWORD length = 0;
    if (FAILED(IMFMediaBuffer_Lock(buffer, &top, NULL, &length))) return 0;
    int64_t row = frame.pitch < 0 ? -frame.pitch : frame.pitch;
    if (row >= (int64_t)frame.w * 4 && (uint64_t)row * frame.h <= length) {
        frame.top = frame.pitch < 0 ? top + row * (frame.h - 1) : top;
        handle = fitted_part(frame, part, side);
    }
    IMFMediaBuffer_Unlock(buffer);
    return handle;
}
static uint64_t picture_of(IMFSourceReader *reader, IMFSample *sample, uint32_t side) {
    IMFMediaType *shape = NULL;
    IMFMediaBuffer *buffer = NULL;
    UINT64 size = 0;
    UINT32 stride = 0;
    uint64_t handle = 0;
    HRESULT hr = IMFSourceReader_GetCurrentMediaType(reader, video, &shape);
    if (SUCCEEDED(hr)) hr = IMFMediaType_GetUINT64(shape, &MF_MT_FRAME_SIZE, &size);
    if (SUCCEEDED(hr)) hr = IMFSample_ConvertToContiguousBuffer(sample, &buffer);
    Frame frame = {.w = (uint32_t)(size >> 32), .h = (uint32_t)size, .turns = turns_of(reader)};
    if (SUCCEEDED(hr) && frame.w && frame.h && frame.w <= 16384 && frame.h <= 16384) {
        bool says = SUCCEEDED(IMFMediaType_GetUINT32(shape, &MF_MT_DEFAULT_STRIDE, &stride));
        frame.pitch = says ? (int32_t)stride : (int64_t)frame.w * 4;
        handle = picture_in(buffer, frame, shown_part(shape, &frame), side);
    }
    if (buffer) IMFMediaBuffer_Release(buffer);
    if (shape) IMFMediaType_Release(shape);
    return handle;
}
uint64_t cv_markup_open_video(const uint8_t *bytes, uint64_t count, uint64_t side) {
    WCHAR *path = side && side <= 8192 ? wide(bytes, count) : NULL;
    if (!path) return 0;
    Media media;
    IMFSourceReader *reader = enter(&media) ? reader_of(&media, path) : NULL;
    IMFSample *sample = reader ? first_sample(reader) : NULL;
    uint64_t handle = sample ? picture_of(reader, sample, (uint32_t)side) : 0;
    if (sample) IMFSample_Release(sample);
    if (reader) IMFSourceReader_Release(reader);
    leave(&media);
    free(path);
    return handle;
}
