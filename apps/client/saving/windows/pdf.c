#include <windows.h>
#include <asyncinfo.h>
#include <roapi.h>
#include <shcore.h>
#include <shlwapi.h>
#include <stdint.h>
#include <string.h>
#include <windows.data.pdf.h>
#include <winstring.h>

typedef __x_ABI_CWindows_CData_CPdf_CIPdfDocumentStatics Reader;
typedef __x_ABI_CWindows_CData_CPdf_CIPdfDocument Document;
typedef __x_ABI_CWindows_CData_CPdf_CIPdfPage Page;
typedef __x_ABI_CWindows_CData_CPdf_CIPdfPageRenderOptions Options;
typedef __x_ABI_CWindows_CStorage_CStreams_CIRandomAccessStream Stream;
typedef IAsyncInfo Work;
typedef __x_ABI_CWindows_CFoundation_CIAsyncAction Drawing;
typedef __FIAsyncOperation_1_Windows__CData__CPdf__CPdfDocument Opening;

enum { LONGEST_SIDE = 2048, PATIENCE_MS = 15000, LOOK_EVERY_MS = 2, PATH_ROOM = 32768 };

static const GUID reader_id = {0x433a0b5f, 0xc007, 0x4788, {0x90, 0xf2, 0x08, 0x14, 0x3d, 0x92, 0x25, 0x99}};
static const GUID options_id = {0x3c98056f, 0xb7cf, 0x4c29, {0x9a, 0x04, 0x52, 0xd9, 0x02, 0x67, 0xf4, 0x25}};
static const GUID stream_id = {0x905a0fe1, 0xbc53, 0x11df, {0x8c, 0x49, 0x00, 0x1e, 0x4f, 0xc6, 0x86, 0xda}};
static const GUID work_id = {0x00000036, 0x0000, 0x0000, {0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46}};

#define DROP(x) do { if (x) (x)->lpVtbl->Release(x); } while (0)

static HSTRING name_of(const WCHAR *text) {
    HSTRING name = nullptr;
    WindowsCreateString(text, (UINT32)wcslen(text), &name);
    return name;
}

static HRESULT finish(IUnknown *begun) {
    Work *work = nullptr;
    AsyncStatus state = Started;
    HRESULT result = begun->lpVtbl->QueryInterface(begun, &work_id, (void **)&work), failure = E_FAIL;
    if (FAILED(result)) return result;
    const ULONGLONG until = GetTickCount64() + PATIENCE_MS;
    while (SUCCEEDED(result = work->lpVtbl->get_Status(work, &state)) && state == Started && GetTickCount64() < until)
        Sleep(LOOK_EVERY_MS);
    if (SUCCEEDED(result) && state != Completed) {
        if (state == Started) work->lpVtbl->Cancel(work);
        work->lpVtbl->get_ErrorCode(work, &failure);
        result = FAILED(failure) ? failure : E_FAIL;
    }
    DROP(work);
    return result;
}

static Stream *open_file(const uint8_t *path, uint64_t length, DWORD mode) {
    static const DWORD written = STGM_CREATE | STGM_READWRITE;
    WCHAR *file = length && length < PATH_ROOM ? calloc(length + 1, sizeof *file) : nullptr;
    IStream *plain = nullptr;
    Stream *stream = nullptr;
    if (file && MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)path, (int)length, file, (int)length)) {
        for (WCHAR *at = file; (at = wcschr(at, L'/'));) *at = L'\\';
        SHCreateStreamOnFileEx(file, mode, FILE_ATTRIBUTE_NORMAL, mode == written, nullptr, &plain);
    }
    if (plain) CreateRandomAccessStreamOverStream(plain, BSOS_DEFAULT, &stream_id, (void **)&stream);
    DROP(plain);
    free(file);
    return stream;
}

static Document *open_document(Stream *from) {
    HSTRING name = name_of(RuntimeClass_Windows_Data_Pdf_PdfDocument);
    Reader *reader = nullptr;
    Opening *opening = nullptr;
    Document *document = nullptr;
    HRESULT result = RoGetActivationFactory(name, &reader_id, (void **)&reader);
    if (SUCCEEDED(result)) result = reader->lpVtbl->LoadFromStreamAsync(reader, from, &opening);
    if (SUCCEEDED(result)) result = finish((IUnknown *)opening);
    if (SUCCEEDED(result)) opening->lpVtbl->GetResults(opening, &document);
    DROP(opening);
    DROP(reader);
    WindowsDeleteString(name);
    return document;
}

static Options *options_for(Page *page) {
    HSTRING name = name_of(RuntimeClass_Windows_Data_Pdf_PdfPageRenderOptions);
    IInspectable *made = nullptr;
    Options *options = nullptr;
    __x_ABI_CWindows_CFoundation_CSize size = {0};
    if (SUCCEEDED(RoActivateInstance(name, &made))) made->lpVtbl->QueryInterface(made, &options_id, (void **)&options);
    DROP(made);
    WindowsDeleteString(name);
    if (!options || FAILED(page->lpVtbl->get_Size(page, &size)) || !(size.Width > 0) || !(size.Height > 0)) {
        DROP(options);
        return nullptr;
    }
    const float scale = LONGEST_SIDE / (size.Width > size.Height ? size.Width : size.Height);
    const UINT32 width = (UINT32)(size.Width * scale + 0.5f), height = (UINT32)(size.Height * scale + 0.5f);
    options->lpVtbl->put_DestinationWidth(options, width ? width : 1);
    options->lpVtbl->put_DestinationHeight(options, height ? height : 1);
    options->lpVtbl->put_IsIgnoringHighContrast(options, TRUE);
    return options;
}

static bool draw(Page *page, Stream *to) {
    Options *options = options_for(page);
    Drawing *drawing = nullptr;
    const bool is_drawn = options && SUCCEEDED(page->lpVtbl->RenderWithOptionsToStreamAsync(page, to, options, &drawing)) &&
                          SUCCEEDED(finish((IUnknown *)drawing));
    DROP(drawing);
    DROP(options);
    return is_drawn;
}

static uint64_t draw_page(const uint8_t *path, uint64_t length, uint64_t number, const uint8_t *out, uint64_t size) {
    Stream *from = open_file(path, length, STGM_READ | STGM_SHARE_DENY_WRITE), *to = nullptr;
    Document *document = from ? open_document(from) : nullptr;
    Page *page = nullptr;
    UINT32 pages = 0;
    if (document) document->lpVtbl->get_PageCount(document, &pages);
    if (number && number <= pages) document->lpVtbl->GetPage(document, (UINT32)number - 1, &page);
    if (page) to = open_file(out, size, STGM_CREATE | STGM_READWRITE);
    const bool is_drawn = to && draw(page, to);
    DROP(to);
    DROP(page);
    DROP(document);
    DROP(from);
    return is_drawn ? pages : 0;
}

uint64_t cv_markup_pdf(const uint8_t *path, uint64_t length, uint64_t number, const uint8_t *out, uint64_t size) {
    const HRESULT joined = RoInitialize(RO_INIT_MULTITHREADED);
    const uint64_t pages = draw_page(path, length, number, out, size);
    if (SUCCEEDED(joined)) RoUninitialize();
    return pages;
}
