// Pictures and files that come from other apps, and go to them. Included by host_test.c.
#include "pictures_win.h"
#include <wincodec.h>

static bool offer(IDataObject *data, const WCHAR *format, LONG index, const void *bytes, size_t n) {
    FORMATETC kind = {format ? (CLIPFORMAT)RegisterClipboardFormatW(format) : CF_DIB, NULL, DVASPECT_CONTENT, index, TYMED_HGLOBAL};
    STGMEDIUM medium = {.tymed = TYMED_HGLOBAL, .hGlobal = GlobalAlloc(GMEM_MOVEABLE, n)};
    memcpy(GlobalLock(medium.hGlobal), bytes, n);
    GlobalUnlock(medium.hGlobal);
    return SUCCEEDED(IDataObject_SetData(data, &kind, &medium, TRUE));
}
typedef struct { uint32_t kind, state, w, h, bytes; char source[600], name[200]; } Item;
static const uint8_t *next_item(const uint8_t *at, Item *out) {
    memcpy(out, at, 20);
    at += 20;
    for (int i = 0; i < 2; i++) {
        uint32_t n;
        memcpy(&n, at, 4);
        char *to = i ? out->name : out->source;
        assert(n < (i ? sizeof out->name : sizeof out->source));
        memcpy(to, at + 4, n);
        to[n] = 0;
        at += 4 + n;
    }
    return at;
}
// What arrives when `data` is dropped. Gives how many there are.
static int dropped(uint64_t host, IDataObject *data, Item *out, int most) {
    IDropTarget *target = ui_win_drop_target(host);
    const POINTL at = {10, 20};
    DWORD effect = DROPEFFECT_COPY;
    assert(SUCCEEDED(IDropTarget_DragEnter(target, data, 0, at, &effect)) && effect == DROPEFFECT_COPY);
    assert(blood_ui_answer_drop(host, 1));
    assert(SUCCEEDED(IDropTarget_Drop(target, data, 0, at, &effect)) && effect == DROPEFFECT_COPY);
    IDropTarget_Release(target);
    static uint8_t bytes[8192];
    const size_t size = blood_ui_parcels(host, 3, NULL, 0);
    assert(size && size <= sizeof bytes && blood_ui_parcels(host, 3, bytes, sizeof bytes) == size);
    int n = 0;
    for (const uint8_t *p = bytes; p < bytes + size && n < most; n++) p = next_item(p, &out[n]);
    return n;
}
static IDataObject *nothing(void) {
    IDataObject *data = NULL;
    assert(SUCCEEDED(SHCreateDataObject(NULL, 0, NULL, NULL, &IID_IDataObject, (void **)&data)));
    return data;
}

// Three by two, as Print Screen leaves it: rows from below, and nothing that says how transparent it is.
typedef struct { BITMAPINFOHEADER head; uint32_t pixels[6]; } Shot;
static const Shot shot = {{.biSize = sizeof(BITMAPINFOHEADER), .biWidth = 3, .biHeight = 2, .biPlanes = 1, .biBitCount = 32}, {0x0000FF, 0x00FF00, 0xFF0000, 0x102030, 0x405060, 0x708090}};
static void test_bitmap(uint64_t host) {
    IDataObject *data = nothing();
    Item item;
    assert(offer(data, NULL, -1, &shot, sizeof shot) && dropped(host, data, &item, 1) == 1);
    assert(item.kind == 0 && item.state == 1 && item.w == 3 && item.h == 2 && !*item.name && !strncmp(item.source, "held:", 5));
    size_t size;
    uint8_t *png = picture_held(picture_id(item.source), &size), *bitmap = picture_bitmap(item.source, &size);
    assert(png && is_png(png, 100) && bitmap && size == sizeof shot);
    for (int i = 0; i < 6; i++) assert((((Shot *)bitmap)->pixels[i] & 0xFFFFFF) == shot.pixels[i]);
    free(png);
    free(bitmap);

    char path[MAX_PATH], folder[MAX_PATH];
    GetTempPathA(sizeof folder, folder);
    snprintf(path, sizeof path, "%sblood-given-%lu/new/a.png", folder, GetCurrentProcessId());
    const uint64_t id = picture_id(item.source);
    assert(blood_ui_save_parcel(id, (const uint8_t *)path, strlen(path)) == 1);
    char source[MAX_PATH + 5];
    snprintf(source, sizeof source, "file:%s", path);
    uint32_t w, h;
    assert(picture_size(source, &w, &h) && w == 3 && h == 2);
    DeleteFileA(path);
    for (int i = 0; i < 2; i++) {
        *strrchr(path, '/') = 0;
        RemoveDirectoryA(path);
    }
    assert(blood_ui_release_parcel(id) == 1 && !blood_ui_release_parcel(id) && !blood_ui_save_parcel(id, (const uint8_t *)path, strlen(path)));
    IDataObject_Release(data);
}
// Out of an archive or a mail: only a name until somebody takes it. A folder beside it has nothing to give.
static void written_file(uint64_t host, const WCHAR *name, const void *bytes, size_t n, Item *out) {
    struct { UINT count; FILEDESCRIPTORW files[2]; } group = {.count = 2};
    wcscpy_s(group.files[0].cFileName, MAX_PATH, name);
    wcscpy_s(group.files[1].cFileName, MAX_PATH, L"folder");
    group.files[1].dwFlags = FD_ATTRIBUTES;
    group.files[1].dwFileAttributes = FILE_ATTRIBUTE_DIRECTORY;
    IDataObject *data = nothing();
    assert(offer(data, L"FileGroupDescriptorW", -1, &group, sizeof group) && offer(data, L"FileContents", 0, bytes, n) && dropped(host, data, out, 1) == 1);
    IDataObject_Release(data);
}
static void test_written_files(uint64_t host) {
    Item item;
    char text[8] = {0};
    written_file(host, L"folder\\notes.txt", "hello", 5, &item);
    assert(item.kind == 1 && item.state == 1 && item.bytes == 5 && !strcmp(item.name, "notes.txt") && !strncmp(item.source, "file:", 5));
    FILE *file = NULL;
    assert(!fopen_s(&file, item.source + 5, "rb") && fread(text, 1, sizeof text, file) == 5 && !strcmp(text, "hello"));
    fclose(file);
    size_t size;
    uint8_t *png = picture_png_of_bitmap((const uint8_t *)&shot, sizeof shot, &size);
    written_file(host, L"Sky.png", png, size, &item);
    assert(item.kind == 0 && item.state == 1 && item.w == 3 && !strcmp(item.name, "Sky.png") && !strncmp(item.source, "held:", 5));
    assert(blood_ui_release_parcel(picture_id(item.source)));
    free(png);
}

// Four corners in their own color, stored as `orientation` says, and what shows where.
static uint32_t corner(const uint8_t *bitmap, bool right, bool below) {
    BITMAPINFOHEADER head;
    memcpy(&head, bitmap, sizeof head);
    const LONG x = right ? head.biWidth - 4 : 3, y = below ? 3 : head.biHeight - 4;
    uint32_t pixel;
    memcpy(&pixel, bitmap + sizeof head + ((size_t)y * head.biWidth + x) * 4, 4);
    return (pixel >> 23 & 1) << 2 | (pixel >> 15 & 1) << 1 | (pixel >> 7 & 1);
}
static void test_orientations(void) {
    enum { W = 64, H = 32, R = 4, G = 2, B = 1, Y = 6 };
    static const uint8_t shown[9][4] = {[1] = {R, G, B, Y}, [2] = {G, R, Y, B}, [3] = {Y, B, G, R}, [4] = {B, Y, R, G}, [5] = {R, B, G, Y}, [6] = {B, R, Y, G}, [7] = {Y, G, B, R}, [8] = {G, Y, R, B}};
    static uint8_t rgb[W * H * 3];
    for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
        const int c = y < H / 2 ? (x < W / 2 ? R : G) : (x < W / 2 ? B : Y);
        for (int i = 0; i < 3; i++) rgb[(y * W + x) * 3 + i] = c >> i & 1 ? 255 : 0; // Blue comes first.
    }
    char folder[MAX_PATH], source[MAX_PATH + 40];
    WCHAR path[MAX_PATH];
    GetTempPathA(sizeof folder, folder);
    snprintf(source, sizeof source, "file:%sblood-turned-%lu.jpg", folder, GetCurrentProcessId());
    MultiByteToWideChar(CP_UTF8, 0, source + 5, -1, path, MAX_PATH);
    IWICImagingFactory *factory;
    assert(SUCCEEDED(CoCreateInstance(&CLSID_WICImagingFactory, NULL, CLSCTX_INPROC_SERVER, &IID_IWICImagingFactory, (void **)&factory)));
    for (USHORT o = 1; o <= 8; o++) {
        IWICStream *to;
        IWICBitmapEncoder *encoder;
        IWICBitmapFrameEncode *frame;
        IWICMetadataQueryWriter *words;
        WICPixelFormatGUID format = GUID_WICPixelFormat24bppBGR;
        const PROPVARIANT said = {.vt = VT_UI2, .uiVal = o};
        assert(SUCCEEDED(IWICImagingFactory_CreateStream(factory, &to)) && SUCCEEDED(IWICStream_InitializeFromFilename(to, path, GENERIC_WRITE)));
        assert(SUCCEEDED(IWICImagingFactory_CreateEncoder(factory, &GUID_ContainerFormatJpeg, NULL, &encoder)) && SUCCEEDED(IWICBitmapEncoder_Initialize(encoder, (IStream *)to, WICBitmapEncoderNoCache)));
        assert(SUCCEEDED(IWICBitmapEncoder_CreateNewFrame(encoder, &frame, NULL)) && SUCCEEDED(IWICBitmapFrameEncode_Initialize(frame, NULL)) && SUCCEEDED(IWICBitmapFrameEncode_SetSize(frame, W, H)));
        assert(SUCCEEDED(IWICBitmapFrameEncode_SetPixelFormat(frame, &format)) && SUCCEEDED(IWICBitmapFrameEncode_GetMetadataQueryWriter(frame, &words)));
        assert(SUCCEEDED(IWICMetadataQueryWriter_SetMetadataByName(words, L"/app1/ifd/{ushort=274}", &said)));
        assert(SUCCEEDED(IWICBitmapFrameEncode_WritePixels(frame, H, W * 3, sizeof rgb, rgb)) && SUCCEEDED(IWICBitmapFrameEncode_Commit(frame)) && SUCCEEDED(IWICBitmapEncoder_Commit(encoder)));
        IWICMetadataQueryWriter_Release(words);
        IWICBitmapFrameEncode_Release(frame);
        IWICBitmapEncoder_Release(encoder);
        IWICStream_Release(to);
        uint32_t w, h;
        size_t size;
        assert(picture_size(source, &w, &h) && w == (o < 5 ? W : H) && h == (o < 5 ? H : W));
        uint8_t *bitmap = picture_bitmap(source, &size);
        assert(bitmap && size == sizeof(BITMAPINFOHEADER) + W * H * 4);
        for (int i = 0; i < 4; i++)
            if (corner(bitmap, i & 1, i & 2) != shown[o][i]) { fprintf(stderr, "orientation %d, corner %d: %u\n", o, i, corner(bitmap, i & 1, i & 2)); abort(); }
        free(bitmap);
    }
    IWICImagingFactory_Release(factory);
    DeleteFileW(path);
}

// How long a large screenshot takes, which is pasted while somebody waits.
static void time_a_screenshot(void) {
    const LONG w = 3840, h = 2160;
    const size_t bytes = sizeof(BITMAPINFOHEADER) + (size_t)w * h * 4;
    uint8_t *bitmap = malloc(bytes);
    const BITMAPINFOHEADER head = {.biSize = sizeof head, .biWidth = w, .biHeight = h, .biPlanes = 1, .biBitCount = 32};
    memcpy(bitmap, &head, sizeof head);
    uint32_t *pixels = (uint32_t *)(bitmap + sizeof head);
    for (LONG y = 0; y < h; y++) for (LONG x = 0; x < w; x++) pixels[y * w + x] = (y / 20 % 2 && (x * 7919 ^ y * 31) % 11 < 4) ? 0x202020 : 0xF6F6F6;
    const ULONGLONG begun = GetTickCount64();
    size_t size;
    uint8_t *png = picture_png_of_bitmap(bitmap, bytes, &size);
    assert(png);
    printf("a screenshot of 3840x2160 became a PNG of %zu KB in %llu ms\n", size / 1024, GetTickCount64() - begun);
    free(png);
    free(bitmap);
}
static void test_given(uint64_t host) {
    test_bitmap(host);
    test_written_files(host);
    test_orientations();
    time_a_screenshot();
}
