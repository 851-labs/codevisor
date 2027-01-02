#define COBJMACROS
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <shellapi.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <initguid.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

DEFINE_GUID(CLSID_MMDeviceEnumerator, 0xBCDE0395, 0xE52F, 0x467C, 0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E);
DEFINE_GUID(IID_IMMDeviceEnumerator, 0xA95664D2, 0x9614, 0x4F35, 0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6);
DEFINE_GUID(IID_IAudioClient2, 0x726778CD, 0xF60A, 0x4EDA, 0x82, 0xDE, 0xE4, 0x76, 0x10, 0xCD, 0x78, 0xAA);
DEFINE_GUID(IID_IAudioCaptureClient, 0xC8ADBD64, 0xE71E, 0x48A0, 0xA4, 0xDE, 0x18, 0x5C, 0x39, 0x5C, 0xD3, 0x17);
DEFINE_GUID(IID_IAudioRenderClient, 0xF294ACFC, 0x3146, 0x4483, 0xA7, 0xBF, 0xAD, 0xDC, 0xA7, 0xC2, 0x60, 0xE2);

typedef struct {
    IAudioClient2 *in, *out;
    IAudioCaptureClient *mic;
    IAudioRenderClient *speaker;
    IMMDeviceEnumerator *devices;
    LPWSTR input_id, output_id;
    ULONGLONG next_check;
    UINT32 capacity;
    HRESULT result;
    uint8_t queue[11520];
    size_t length;
} Device;

static HRESULT endpoint(IMMDeviceEnumerator *devices, EDataFlow flow, int call, IAudioClient2 **client, LPWSTR *id) {
    IMMDevice *device = NULL;
    HRESULT hr = IMMDeviceEnumerator_GetDefaultAudioEndpoint(devices, flow, call ? eCommunications : eMultimedia, &device);
    if (FAILED(hr)) return hr;
    if (call) hr = IMMDevice_GetId(device, id);
    if (SUCCEEDED(hr)) hr = IMMDevice_Activate(device, &IID_IAudioClient2, CLSCTX_ALL, NULL, (void **)client);
    IMMDevice_Release(device);
    if (FAILED(hr)) return hr;
    AudioClientProperties props = {sizeof props, FALSE, call ? AudioCategory_Communications : AudioCategory_Media, 0};
    hr = IAudioClient2_SetClientProperties(*client, &props);
    if (FAILED(hr)) return hr;
    WAVEFORMATEX format = {WAVE_FORMAT_PCM, 1, 48000, 96000, 2, 16, 0};
    return IAudioClient2_Initialize(*client, AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
        600000, 0, &format, NULL);
}

static HRESULT start(Device *d, int duplex) {
    HRESULT hr = CoCreateInstance(&CLSID_MMDeviceEnumerator, NULL, CLSCTX_ALL,
                                  &IID_IMMDeviceEnumerator, (void **)&d->devices);
    if (FAILED(hr)) return hr;
    hr = endpoint(d->devices, eRender, duplex, &d->out, &d->output_id);
    if (SUCCEEDED(hr) && duplex) hr = endpoint(d->devices, eCapture, 1, &d->in, &d->input_id);
    if (SUCCEEDED(hr)) hr = IAudioClient2_GetBufferSize(d->out, &d->capacity);
    if (SUCCEEDED(hr)) hr = IAudioClient2_GetService(d->out, &IID_IAudioRenderClient, (void **)&d->speaker);
    if (SUCCEEDED(hr) && duplex) hr = IAudioClient2_GetService(d->in, &IID_IAudioCaptureClient, (void **)&d->mic);
    if (SUCCEEDED(hr) && duplex) hr = IAudioClient2_Start(d->in);
    if (SUCCEEDED(hr)) hr = IAudioClient2_Start(d->out);
    return hr;
}

void cv_voice_permissions(void) {
    ShellExecuteW(NULL, L"open", L"ms-settings:privacy-microphone", NULL, NULL, SW_SHOWNORMAL);
}
void cv_voice_sound_settings(void) { ShellExecuteW(NULL, L"open", L"ms-settings:sound", NULL, NULL, SW_SHOWNORMAL); }

uint64_t cv_voice_open(uint64_t duplex) {
    Device *d = calloc(1, sizeof *d);
    if (!d) return 0;
    if (FAILED(CoInitializeEx(NULL, COINIT_MULTITHREADED))) { free(d); return 0; }
    d->result = start(d, duplex != 0);
    return (uint64_t)d;
}

static int changed(Device *d, EDataFlow flow, LPCWSTR previous) {
    IMMDevice *current = NULL;
    if (FAILED(IMMDeviceEnumerator_GetDefaultAudioEndpoint(d->devices, flow, eCommunications, &current))) return 0;
    LPWSTR id = NULL;
    HRESULT result = IMMDevice_GetId(current, &id);
    IMMDevice_Release(current);
    int different = SUCCEEDED(result) && id && wcscmp(previous, id) != 0;
    CoTaskMemFree(id);
    return different;
}

uint64_t cv_voice_status(uint64_t handle) {
    Device *d = (Device *)handle;
    if (!d) return 3;
    if (d->result == E_ACCESSDENIED) return 2;
    if (d->mic && d->input_id && d->output_id) {
        if (d->result == AUDCLNT_E_DEVICE_INVALIDATED) return 4;
        ULONGLONG now = GetTickCount64();
        if (now >= d->next_check) {
            d->next_check = now + 1000;
            if (changed(d, eRender, d->output_id) || changed(d, eCapture, d->input_id)) return 4;
        }
    }
    return FAILED(d->result) ? 3 : 1;
}

uint64_t cv_voice_cancels_echo(uint64_t handle) { return handle != 0; }

uint64_t cv_voice_read(uint64_t h, uint8_t *pcm, uint64_t n) {
    Device *d = (Device *)h;
    if (!d || !d->mic || n != 1920 || FAILED(d->result)) return 0;
    while (d->length < n) {
        BYTE *data = NULL;
        UINT32 frames = 0;
        DWORD flags;
        d->result = IAudioCaptureClient_GetBuffer(d->mic, &data, &frames, &flags, NULL, NULL);
        if (FAILED(d->result) || !frames) return 0;
        size_t size = (size_t)frames * 2;
        if (size > sizeof d->queue - d->length) size = sizeof d->queue - d->length;
        if (flags & AUDCLNT_BUFFERFLAGS_SILENT) memset(d->queue + d->length, 0, size);
        else memcpy(d->queue + d->length, data, size);
        d->length += size;
        d->result = IAudioCaptureClient_ReleaseBuffer(d->mic, frames);
        if (FAILED(d->result)) return 0;
    }
    memcpy(pcm, d->queue, n);
    d->length -= n;
    memmove(d->queue, d->queue + n, d->length);
    return n;
}

uint64_t cv_voice_write(uint64_t h, const uint8_t *pcm, uint64_t n) {
    Device *d = (Device *)h;
    if (!d || !d->speaker || !n || n > 1920 || n % 2 || FAILED(d->result)) return 0;
    UINT32 padding, frames = (UINT32)n / 2;
    d->result = IAudioClient2_GetCurrentPadding(d->out, &padding);
    if (FAILED(d->result) || padding + frames > d->capacity) return 0;
    BYTE *data = NULL;
    d->result = IAudioRenderClient_GetBuffer(d->speaker, frames, &data);
    if (FAILED(d->result)) return 0;
    memcpy(data, pcm, n);
    d->result = IAudioRenderClient_ReleaseBuffer(d->speaker, frames, 0);
    return SUCCEEDED(d->result) ? n : 0;
}

void cv_voice_close(uint64_t handle) {
    Device *d = (Device *)handle;
    if (!d) return;
    if (d->in) IAudioClient2_Stop(d->in);
    if (d->out) IAudioClient2_Stop(d->out);
    if (d->mic) IAudioCaptureClient_Release(d->mic);
    if (d->speaker) IAudioRenderClient_Release(d->speaker);
    if (d->in) IAudioClient2_Release(d->in);
    if (d->out) IAudioClient2_Release(d->out);
    CoTaskMemFree(d->input_id);
    CoTaskMemFree(d->output_id);
    if (d->devices) IMMDeviceEnumerator_Release(d->devices);
    free(d);
    CoUninitialize();
}
