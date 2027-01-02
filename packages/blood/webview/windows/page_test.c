// The browser on Windows as the client uses it: page.c with its real program beside it, in a plain window.
// Needs build/browser, a desktop, and nothing from the network.
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <winsock2.h>
#include <windows.h>
#include <tlhelp32.h>

#pragma comment(lib, "ws2_32")
#pragma comment(lib, "advapi32")

extern int32_t web_start(void);
extern void web_keep(const uint8_t *profile, size_t length, const uint8_t *cache, size_t size);
extern uint64_t web_open(uint32_t slot, const uint8_t *url, size_t length, const uint8_t *proxy, size_t size);
extern void web_action(uint32_t slot, int32_t action, const uint8_t *text, size_t length);
extern uint64_t web_take(uint32_t slot, uint8_t *out, size_t capacity);
extern uint64_t web_pixels(uint32_t slot, uint8_t *out, size_t capacity, uint32_t *width, uint32_t *height, double *scale);
extern int32_t web_attach(uint64_t host, uint32_t slot, uint64_t view);
extern void web_stop(void);
extern void web_dark(int32_t is);

#include "../protocol.h"

// Long enough for a computer that builds at the same time.
enum { PATIENCE_MS = 90000, LONGEST_END_MS = 10000, WIDTH = 640, HEIGHT = 480, MOST = 8 };
static HWND client;
static HANDLE news;

void blood_windows_wake(void) { SetEvent(news); }
uint64_t blood_win_surface_view(uint64_t host, uint64_t slot, uint64_t window) {
    (void)host;
    (void)slot;
    const HWND page = (HWND)(uintptr_t)window;
    if (!page) return 1;
    SetParent(page, client);
    return MoveWindow(page, 0, 0, WIDTH, HEIGHT, TRUE);
}
// Each page's news since somebody last did something with it, one in a line. Several things can come in one, in any
// order, so whoever waits for one after the other finds both. What came before `since` was still the page before.
static struct { char text[1 << 17], since[32]; size_t size; } pages[MOST];
static const char *said = "";
static void take_news(uint32_t slot) {
    MsgWaitForMultipleObjects(1, &news, FALSE, 50, QS_ALLINPUT);
    for (MSG m; PeekMessageW(&m, NULL, 0, 0, PM_REMOVE);) DispatchMessageW(&m);
    char *at = pages[slot].text + pages[slot].size;
    const size_t room = sizeof pages[slot].text - pages[slot].size - 2;
    const uint64_t more = web_take(slot, (uint8_t *)at, room);
    assert(more < room);
    if (!more) return;
    at[more] = '\n';
    at[more + 1] = 0;
    pages[slot].size += more + 1;
}
static void forget(uint32_t slot) {
    pages[slot].size = 0;
    *pages[slot].text = *pages[slot].since = 0;
}
// Waits until the page says `what`.
static bool hears(uint32_t slot, const char *what) {
    said = pages[slot].text;
    for (const ULONGLONG until = GetTickCount64() + PATIENCE_MS; GetTickCount64() < until;) {
        take_news(slot);
        const char *from = strstr(said, pages[slot].since);
        while (from && from > said && from[-1] != '\n') from--;
        if (from && strstr(from, what)) return true;
    }
    fprintf(stderr, "page %u never said %s, but: %.600s\n", slot, what, said);
    return false;
}
static void open_page(uint32_t slot, const char *address) {
    const uint64_t window = web_open(slot, (const uint8_t *)address, strlen(address), NULL, 0);
    assert(window && web_attach(1, slot, window));
}
static void act(uint32_t slot, int action, const char *text) {
    // What came until now belongs to what was before.
    take_news(slot);
    forget(slot);
    web_action(slot, action, (const uint8_t *)text, strlen(text));
}
// The color in the corner of each page, which no other one has there. So it says when that page is the one to see.
static uint8_t corner[MOST];
static void visit(uint32_t slot, const char *page) {
    static uint8_t last;
    char address[4096];
    corner[slot] = ++last;
    sprintf_s(address, sizeof address,
              "data:text/html,%s<i style='position:fixed;left:0;top:0;width:4px;height:4px;pointer-events:none;"
              "background:rgb(1,2,%u)'></i>", page, last);
    act(slot, ACTION_VISIT, address);
    sprintf_s(pages[slot].since, sizeof pages[slot].since, "rgb(1,2,%u)", last);
}
// Chromium throws away what somebody does before the page has drawn for the first time.
static void wait_for_page(uint32_t slot) {
    uint8_t *pixels = NULL;
    assert(hears(slot, "\"finished\":true"));
    for (const ULONGLONG until = GetTickCount64() + PATIENCE_MS; GetTickCount64() < until;) {
        uint32_t width = 0, height = 0;
        double scale = 0;
        act(slot, ACTION_CAPTURE, "");
        assert(hears(slot, "\"picture\":true"));
        const uint64_t size = web_pixels(slot, NULL, 0, &width, &height, &scale);
        pixels = realloc(pixels, size);
        assert(size && pixels && web_pixels(slot, pixels, size, &width, &height, &scale) == size);
        const uint8_t *there = pixels + (size_t)width * 4 + 4;
        if (there[0] == 1 && there[1] == 2 && there[2] == corner[slot]) { free(pixels); return; }
    }
    assert(!"the page never drew");
}
static void picture_has(uint32_t slot, uint8_t red, uint8_t green, uint8_t blue) {
    uint32_t width = 0, height = 0;
    double scale = 0;
    act(slot, ACTION_CAPTURE, "");
    assert(hears(slot, "\"picture\":true"));
    const uint64_t size = web_pixels(slot, NULL, 0, &width, &height, &scale);
    uint8_t *pixels = malloc(size);
    assert(size && pixels && web_pixels(slot, pixels, size, &width, &height, &scale) == size);
    printf("picture %ux%u at %.2f\n", width, height, scale);
    assert(width == (uint32_t)WIDTH && height == (uint32_t)HEIGHT && size == (uint64_t)width * height * 4);
    const uint8_t *middle = pixels + (size_t)(height / 2 * width + width / 2) * 4;
    printf("middle %u %u %u %u\n", middle[0], middle[1], middle[2], middle[3]);
    assert(middle[0] == red && middle[1] == green && middle[2] == blue && middle[3] == 255);
    free(pixels);
}
static HWND innermost(int x, int y) {
    HWND inside = ChildWindowFromPointEx(client, (POINT){x, y}, CWP_SKIPINVISIBLE);
    for (HWND next; (next = GetWindow(inside, GW_CHILD));) inside = next;
    return inside;
}
static void click(int x, int y) {
    const HWND inside = innermost(x, y);
    PostMessageW(inside, WM_MOUSEMOVE, 0, MAKELPARAM(x, y));
    PostMessageW(inside, WM_LBUTTONDOWN, MK_LBUTTON, MAKELPARAM(x, y));
    PostMessageW(inside, WM_LBUTTONUP, 0, MAKELPARAM(x, y));
}
static void end_browser(void) {
    int ended = 0;
    PROCESSENTRY32W entry = {.dwSize = sizeof entry};
    const HANDLE all = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    for (BOOL more = Process32FirstW(all, &entry); more; more = Process32NextW(all, &entry)) {
        if (entry.th32ParentProcessID != GetCurrentProcessId() || _wcsicmp(entry.szExeFile, L"" BROWSER_PROGRAM ".exe")) continue;
        // The one before can still be on its way out, and then there is nothing to end.
        const HANDLE process = OpenProcess(PROCESS_TERMINATE, FALSE, entry.th32ProcessID);
        if (!process) continue;
        if (TerminateProcess(process, 1)) ended++;
        CloseHandle(process);
    }
    CloseHandle(all);
    assert(ended);
}
// Ctrl is down for a moment only. Windows that lie in each other share what is down, also across programs.
static void send_with_control(UINT message, WPARAM wp, LPARAM lp) {
    BYTE before[256], keys[256];
    GetKeyboardState(before);
    memcpy(keys, before, sizeof keys);
    keys[VK_CONTROL] = keys[VK_LCONTROL] = 0x80;
    SetKeyboardState(keys);
    PostMessageW(innermost(WIDTH / 2, HEIGHT / 2), message, wp, lp);
    Sleep(100);
    SetKeyboardState(before);
}
static UINT key_message;
static WPARAM handed_over;
static LRESULT CALLBACK client_proc(HWND window, UINT message, WPARAM wp, LPARAM lp) {
    if (message == key_message && (wp >> 16 & 0xFFFF) == WM_KEYDOWN) handed_over = wp;
    return DefWindowProcW(window, message, wp, lp);
}
static bool hands_over(WPARAM what) {
    for (const ULONGLONG until = GetTickCount64() + PATIENCE_MS; handed_over != what && GetTickCount64() < until; Sleep(10))
        for (MSG m; PeekMessageW(&m, NULL, 0, 0, PM_REMOVE);) DispatchMessageW(&m);
    if (handed_over != what) fprintf(stderr, "the page gave the key %llx\n", handed_over);
    return handed_over == what;
}
static bool page_gets_keyboard(bool is_page) {
    for (const ULONGLONG until = GetTickCount64() + PATIENCE_MS; IsChild(client, GetFocus()) != is_page && GetTickCount64() < until; Sleep(10))
        for (MSG m; PeekMessageW(&m, NULL, 0, 0, PM_REMOVE);) DispatchMessageW(&m);
    return GetFocus() && IsChild(client, GetFocus()) == is_page;
}

static COLORREF on_screen(int x, int y) {
    POINT at = {x, y};
    ClientToScreen(client, &at);
    const HDC screen = GetDC(NULL);
    const COLORREF color = GetPixel(screen, at.x, at.y);
    ReleaseDC(NULL, screen);
    return color;
}
static bool shows(int x, int y, COLORREF color) {
    for (const ULONGLONG until = GetTickCount64() + PATIENCE_MS; on_screen(x, y) != color && GetTickCount64() < until; Sleep(10))
        for (MSG m; PeekMessageW(&m, NULL, 0, 0, PM_REMOVE);) DispatchMessageW(&m);
    return on_screen(x, y) == color;
}
// A device that is larger than the pane is shown smaller. Chromium shows the page in full size while it takes a picture of it,
// and then only its blue quarter would be in sight.
static void stay_small(uint32_t slot) {
    const COLORREF green = RGB(0, 255, 0);
    const int x = WIDTH * 3 / 4, y = HEIGHT * 3 / 4;
    visit(slot, "<body style='background:rgb(0,128,255)'><div style='position:fixed;left:50%25;top:50%25;width:50%25;height:50%25;background:rgb(0,255,0)'>");
    assert(hears(slot, "\"finished\":true"));
    act(slot, ACTION_DEVICE, "{\"id\":10,\"width\":1280,\"height\":960,\"ratio\":1,\"mobile\":false,\"touch\":false}");
    assert(hears(slot, "\"resize\":{\"id\":10,\"ok\":true}") && shows(x, y, green));
    for (int i = 0; i < 20; i++) {
        act(slot, ACTION_CAPTURE, "");
        act(slot, ACTION_CAPTURE, "");
        for (const ULONGLONG until = GetTickCount64() + 60; GetTickCount64() < until;) {
            take_news(slot);
            assert(on_screen(x, y) == green);
        }
    }
    act(slot, ACTION_DEVICE, "{\"id\":11,\"width\":0,\"height\":0,\"ratio\":1,\"mobile\":false,\"touch\":false}");
    assert(hears(slot, "\"resize\":{\"id\":11,\"ok\":true}"));
}
// In a dark app on a light Windows, no page turns light when the next one takes its place, or for the developer tools.
static void stay_dark(uint32_t slot) {
    static const char as_the_app[] = "<style>:root{color-scheme:light dark;background:light-dark(white,black)}</style>";
    visit(slot, as_the_app);
    wait_for_page(slot);
    for (int i = 0; i < 5; i++) {
        visit(slot, as_the_app);
        for (const ULONGLONG until = GetTickCount64() + 500; GetTickCount64() < until;) {
            for (MSG m; PeekMessageW(&m, NULL, 0, 0, PM_REMOVE);) DispatchMessageW(&m);
            assert(on_screen(WIDTH / 2, HEIGHT / 2) != RGB(255, 255, 255));
        }
    }
    visit(slot, "<body><script>const m = matchMedia('(prefers-color-scheme: dark)'), t = () => document.title += m.matches ? "
                "'D' : 'L'; m.onchange = t; t()</script>");
    assert(hears(slot, "\"title\":\"D\""));
    act(slot, ACTION_TOOLS, "");
    for (const ULONGLONG until = GetTickCount64() + 3000; GetTickCount64() < until;) take_news(slot);
    assert(!strstr(pages[slot].text, "\"title\":\"DL"));
    web_dark(0);
    assert(hears(slot, "\"title\":\"DL\""));
}

// ---- A machine whose only page says which cookies came with the request, and makes two

static DWORD WINAPI answer(void *context) {
    const SOCKET one = (SOCKET)context;
    char asked[8192], page[512], whole[1024];
    const int size = recv(one, asked, sizeof asked - 1, 0);
    asked[size > 0 ? size : 0] = 0;
    const char *cookies = strstr(asked, "\r\nCookie: ");
    cookies = cookies ? cookies + strlen("\r\nCookie: ") : "none\r";
    const int length = sprintf_s(page, sizeof page, "<title>Came with: %.*s</title>", (int)strcspn(cookies, "\r"), cookies);
    const int all = sprintf_s(whole, sizeof whole,
                              "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: %d\r\nConnection: close\r\n"
                              "Set-Cookie: lasting=1; Max-Age=100000\r\nSet-Cookie: session=2\r\n\r\n%s", length, page);
    if (size > 0) send(one, whole, all, 0);
    closesocket(one);
    return 0;
}
// Chromium opens one more in advance, which says nothing. So each has a thread of its own.
static DWORD WINAPI serve(void *context) {
    for (SOCKET one; (one = accept((SOCKET)context, NULL, NULL)) != INVALID_SOCKET;)
        CloseHandle(CreateThread(NULL, 0, answer, (void *)one, 0, NULL));
    return 0;
}
static int begin_machine(void) {
    struct sockaddr_in at = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
    int size = sizeof at;
    WSADATA about;
    assert(!WSAStartup(MAKEWORD(2, 2), &about));
    const SOCKET server = socket(AF_INET, SOCK_STREAM, 0);
    assert(!bind(server, (struct sockaddr *)&at, sizeof at) && !listen(server, 8) && !getsockname(server, (struct sockaddr *)&at, &size));
    CloseHandle(CreateThread(NULL, 0, serve, (void *)server, 0, NULL));
    return ntohs(at.sin_port);
}
static void visit_machine(uint32_t slot, int port, const char *title) {
    static const char site[] = "http://page.test/";
    char proxy[256];
    const int size = sprintf_s(proxy, sizeof proxy, "{\"machine\":\"one\",\"endpoint\":\"http://127.0.0.1:%d\",\"username\":\"a\",\"password\":\"b\"}", port);
    const uint64_t window = web_open(slot, (const uint8_t *)site, sizeof site - 1, (const uint8_t *)proxy, (size_t)size);
    assert(window && web_attach(1, slot, window));
    assert(hears(slot, title));
}
// Who signs in stays signed in, also when the next browser starts right behind the one before, and when one ends at once.
static void stay_signed_in(int port) {
    char folder[MAX_PATH], profile[MAX_PATH + 16], cache[MAX_PATH + 16], command[MAX_PATH + 32];
    GetTempPathA(sizeof folder, folder);
    sprintf_s(folder + strlen(folder), sizeof folder - strlen(folder), "page test %lu", GetCurrentProcessId());
    assert(CreateDirectoryA(folder, NULL));
    sprintf_s(profile, sizeof profile, "%s/browser", folder);
    sprintf_s(cache, sizeof cache, "%s/again", folder);
    web_keep((const uint8_t *)profile, strlen(profile), (const uint8_t *)cache, strlen(cache));
    visit_machine(5, port, "Came with: none");
    // As the app ends. Chromium takes an end with an open page for a crash, and then keeps more.
    act(5, ACTION_CLOSE, "");
    assert(hears(5, "\"closed\":true"));
    web_stop();
    visit_machine(6, port, "Came with: lasting=1; session=2");
    end_browser();
    assert(hears(6, "\"error\":-1000"));
    visit_machine(7, port, "Came with: lasting=1; session=2");
    web_stop();
    assert(GetFileAttributesA(cache) != INVALID_FILE_ATTRIBUTES);
    // The folder of the machine has a short name, as Windows gives a whole path only 260 letters.
    WIN32_FIND_DATAA found;
    sprintf_s(command, sizeof command, "%s/Chromium-v2/*", profile);
    const HANDLE search = FindFirstFileA(command, &found);
    while (strlen(found.cFileName) != 16 || strspn(found.cFileName, "0123456789abcdef") != 16) assert(FindNextFileA(search, &found));
    FindClose(search);
    // Until the browser has ended, it holds its files.
    const ULONGLONG ending = GetTickCount64();
    sprintf_s(command, sizeof command, "rmdir /s /q \"%s\" 2>nul", folder);
    while (system(command), GetFileAttributesA(folder) != INVALID_FILE_ATTRIBUTES && GetTickCount64() < ending + PATIENCE_MS) Sleep(100);
    printf("the profile was free after %llu ms\n", GetTickCount64() - ending);
    assert(GetFileAttributesA(folder) == INVALID_FILE_ATTRIBUTES);
}

int main(void) {
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    news = CreateEventW(NULL, FALSE, FALSE, NULL);
    key_message = RegisterWindowMessageW(KEY_MESSAGE);
    const WNDCLASSW kind = {.lpfnWndProc = client_proc, .hInstance = GetModuleHandleW(NULL), .lpszClassName = L"PageTest"};
    RegisterClassW(&kind);
    // Chromium gives the wheel to the window that lies there, whoever got its message.
    client = CreateWindowExW(WS_EX_TOPMOST, L"PageTest", L"Browser test", WS_OVERLAPPEDWINDOW | WS_VISIBLE | WS_CLIPCHILDREN, 40, 40, WIDTH + 40, HEIGHT + 60, NULL, NULL, kind.hInstance, NULL);
    const ULONGLONG begun = GetTickCount64();
    web_dark(1);
    assert(client && web_start());

    SetFocus(client);
    open_page(1, "data:text/html,<title>First %22page%22</title><body style='background:rgb(0,128,255)'>");
    assert(hears(1, "\"finished\":true") && strstr(said, "\"started\":true") && strstr(said, "First \\u0022page\\u0022") && strstr(said, "\"zoom\":100"));
    printf("first page after %llu ms\n", GetTickCount64() - begun);
    picture_has(1, 0, 128, 255);
    assert(GetFocus() == client);
    act(1, ACTION_SHOW, "");
    stay_small(1);
    act(1, ACTION_BACK, "");
    assert(hears(1, "\"finished\":true") && strstr(said, "First"));

    visit(1, "<title>Second</title><script>document.title += window.chrome ? 1 : 2</script>find me, find me");
    assert(hears(1, "\"finished\":true") && strstr(said, "\"back\":1"));
    act(1, ACTION_FIND, "find me");
    assert(hears(1, "\"matches\":2"));
    act(1, ACTION_BACK, "");
    assert(hears(1, "\"finished\":true") && strstr(said, "First") && strstr(said, "\"forward\":1"));

    act(1, ACTION_CHECK, "{\"id\":7,\"expression\":\"1 < 2\"}");
    assert(hears(1, "\"activity\":{\"id\":7,\"safe\":true,\"known\":true}"));
    act(1, ACTION_DEVICE, "{\"id\":8,\"width\":320,\"height\":480,\"ratio\":2,\"mobile\":true,\"touch\":true}");
    assert(hears(1, "\"resize\":{\"id\":8,\"ok\":true}"));
    act(1, ACTION_DEVICE, "{\"id\":9,\"width\":0,\"height\":0,\"ratio\":1,\"mobile\":false,\"touch\":false}");
    assert(hears(1, "\"resize\":{\"id\":9,\"ok\":true}"));

    visit(1, "<body onload='document.title = prompt(%22Name?%22, %22Ada%22)'>");
    assert(hears(1, "\"dialog\":{") && strstr(said, "\"message\":\"Name?\"") && strstr(said, "\"answer\":\"Ada\""));
    char reply[64];
    sprintf_s(reply, sizeof reply, "{\"id\":%d,\"accept\":true,\"text\":\"Grace \\u00e9\"}", atoi(strstr(said, "\"dialog\":{\"id\":") + 15));
    act(1, ACTION_ANSWER, reply);
    assert(hears(1, "\"title\":\"Grace \xc3\xa9\""));

    visit(1, "<body onmousedown='document.title = %22down%22' onclick='document.title = %22clicked%22' "
             "onkeydown='for (const t = Date.now(); Date.now() - t < 200;);'>");
    wait_for_page(1);
    click(WIDTH / 2, HEIGHT / 2);
    assert(hears(1, "\"title\":\"clicked\""));
    // The page thinks about each key. Until it gives this one back, nobody holds Ctrl any more.
    act(1, ACTION_FOCUS, "");
    assert(page_gets_keyboard(true));
    send_with_control(WM_KEYDOWN, 'K', 1);
    assert(hands_over('K' | WM_KEYDOWN << 16 | (WPARAM)KEY_CONTROL << 32));

    // The wheel zooms with Ctrl, which the client has to know to go back to 100 %.
    POINT middle = {WIDTH / 2, HEIGHT / 2};
    ClientToScreen(client, &middle);
    send_with_control(WM_MOUSEWHEEL, MAKEWPARAM(MK_CONTROL, WHEEL_DELTA), MAKELPARAM(middle.x, middle.y));
    assert(hears(1, "\"zoom\":110"));
    act(1, ACTION_ZOOM_RESET, "");
    assert(hears(1, "\"zoom\":100"));

    // Tab goes on in the app behind the last thing in the page, and when that has the keyboard, the page gets no keys.
    visit(1, "<title>One link</title><a href='about:blank' onfocus='document.title = %22On it%22'>Link</a>");
    wait_for_page(1);
    act(1, ACTION_FOCUS, "");
    assert(page_gets_keyboard(true));
    PostMessageW(innermost(WIDTH / 2, HEIGHT / 2), WM_KEYDOWN, VK_TAB, 1);
    assert(hears(1, "\"title\":\"On it\""));
    PostMessageW(innermost(WIDTH / 2, HEIGHT / 2), WM_KEYDOWN, VK_TAB, 1);
    assert(hands_over(VK_TAB | WM_KEYDOWN << 16));
    act(1, ACTION_FOCUS, "");
    assert(page_gets_keyboard(true));
    act(1, ACTION_LEAVE, "");
    assert(page_gets_keyboard(false));

    // A popup keeps its opener, and waits for the client in the slot that it was offered.
    act(1, ACTION_OFFER, "2");
    visit(1, "<body onclick='w = window.open(%22about:blank%22); w.document.write(%22<title>Child</title><body style=background:lime><script>opener.document.title = 1 + 1</script>%22); w.document.close()'>");
    wait_for_page(1);
    click(WIDTH / 2, HEIGHT / 2);
    assert(hears(1, "\"title\":\"2\"") && strstr(said, "\"popup\":2"));
    const uint64_t child = web_open(2, NULL, 0, NULL, 0);
    assert(child && web_attach(1, 2, child));
    assert(hears(2, "\"title\":\"Child\""));
    picture_has(2, 0, 255, 0);

    // Ctrl+T belongs to the app, also while a page has the keyboard.
    act(2, ACTION_SHOW, "");
    act(2, ACTION_CLOSE, "");
    assert(hears(2, "\"closed\":true"));
    act(1, ACTION_VISIT, "http://127.0.0.1:45874/");
    assert(hears(1, "\"error\":-102"));

    // A page that crashes says so, and can be loaded again.
    act(1, ACTION_VISIT, "chrome://crash");
    assert(hears(1, "\"error\":-1000"));
    visit(1, "<title>After the crash</title>");
    assert(hears(1, "\"title\":\"After the crash\""));

    stay_dark(1);

    // Each machine has a proxy. Without one that answers nothing may be reached, not even this computer.
    static const char proxy[] = "{\"machine\":\"one\",\"endpoint\":\"http://127.0.0.1:45874\",\"username\":\"a\",\"password\":\"b\"}";
    static const char address[] = "http://127.0.0.1:45875/";
    const uint64_t window = web_open(3, (const uint8_t *)address, sizeof address - 1, (const uint8_t *)proxy, sizeof proxy - 1);
    assert(window && web_attach(1, 3, window));
    assert(hears(3, "\"error\":-130"));

    // So can all pages when the whole browser ends by itself.
    end_browser();
    assert(hears(1, "\"error\":-1000") && hears(3, "\"error\":-1000"));
    visit(1, "<title>A new browser</title><body style='background:rgb(9,8,7)'>");
    assert(hears(1, "\"finished\":true") && strstr(said, "A new browser"));
    picture_has(1, 9, 8, 7);
    web_action(3, ACTION_VISIT, (const uint8_t *)address, sizeof address - 1);
    assert(hears(3, "\"error\":-130"));

    const ULONGLONG ending = GetTickCount64();
    web_stop();
    printf("ended after %llu ms\n", GetTickCount64() - ending);
    assert(GetTickCount64() - ending < LONGEST_END_MS);

    stay_signed_in(begin_machine());
    puts("the browser works");
}
