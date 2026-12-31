#include "film.c"
#include <stdio.h>
#include <assert.h>
#define OK(expr) assert(SUCCEEDED(expr))
int main(void) {
    static uint32_t pixels[320 * 240];
    const uint8_t file[] = "film-test.mp4";
    assert(dev_tools_film_open(file, sizeof(file) - 1, 321, 240, 60) == NO_ENCODER);
    assert(dev_tools_film_open(file, sizeof(file) - 1, 320, 240, 60) == FINE);
    for (int i = 0; i < 320 * 120; i++)
        pixels[i] = 0xff0000;
    assert(dev_tools_film_add(pixels, 320 * 240, 320, 0) == FINE);
    assert(dev_tools_film_add(pixels, 320 * 120, 320, 30) == FINE);
    assert(dev_tools_film_close(60) == FINE);
    assert(dev_tools_film_close(60) == ENCODER_FAILED);

    OK(CoInitializeEx(NULL, COINIT_APARTMENTTHREADED));
    OK(MFStartup(MF_VERSION, MFSTARTUP_FULL));
    IMFSourceReader *reader = NULL;
    OK(MFCreateSourceReaderFromURL(L"film-test.mp4", NULL, &reader));
    PROPVARIANT time = {0};
    OK(IMFSourceReader_GetPresentationAttribute(reader, MF_SOURCE_READER_MEDIASOURCE, &MF_PD_DURATION, &time));
    assert(time.uhVal.QuadPart > 9900000 && time.uhVal.QuadPart < 10100000);
    IMFMediaType *type = NULL;
    OK(MFCreateMediaType(&type));
    OK(IMFMediaType_SetGUID(type, &MF_MT_MAJOR_TYPE, &MFMediaType_Video));
    OK(IMFMediaType_SetGUID(type, &MF_MT_SUBTYPE, &MFVideoFormat_NV12));
    OK(IMFSourceReader_SetCurrentMediaType(reader, 0, NULL, type));
    int seen = 0;
    for (;;) {
        IMFSample *sample = NULL;
        DWORD flags = 0;
        LONGLONG stamp;
        OK(IMFSourceReader_ReadSample(reader, 0, 0, NULL, &flags, &stamp, &sample));
        if (flags & MF_SOURCE_READERF_ENDOFSTREAM)
            break;
        assert(sample);
        IMFMediaBuffer *buffer = NULL;
        OK(IMFSample_ConvertToContiguousBuffer(sample, &buffer));
        BYTE *p = NULL;
        OK(IMFMediaBuffer_Lock(buffer, &p, NULL, NULL));
        // NV12 luma is near 82 for red, 16 for black, and 235 for white.
        assert(p[320 * 20] > 65 && p[320 * 20] < 100);
        if (stamp < 5000000)
            assert(p[320 * 200] < 32);
        else
            assert(p[320 * 200] > 220);
        seen++;
        IMFMediaBuffer_Unlock(buffer);
        IMFMediaBuffer_Release(buffer);
        IMFSample_Release(sample);
    }
    assert(seen == 60);
    IMFMediaType_Release(type);
    IMFSourceReader_Release(reader);
    MFShutdown();
    CoUninitialize();
}
