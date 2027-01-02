// The pages of ../native.blood on Linux: the client's side. Chromium is in browser/, a program of its own, which starts
// with the first page. It draws each page into memory that both have. The window shows that and gives the page the pointer
// and the keys, as for every guest (../../ui/linux/guests.h).
//
// Everything runs on the thread that polls the windows.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "../heard.h"
#include "../protocol.h"

extern uint64_t blood_linux_open_outside(const uint8_t *what, uint64_t len);
extern uint64_t blood_linux_show_outside(const uint8_t *path, uint64_t len);
extern char **environ;

#define CACHE_SWITCH "--disk-cache-dir="
enum { PATH_ROOM = 4096, LONGEST_END_MS = 2000, LONGEST_SEND_MS = 2000, FIRST_WIDTH = 960, FIRST_HEIGHT = 600, MOST_MESSAGE = 1 << 28, MOST_TEXT = 1 << 24, MOST_FILES = 8 };
// `LOST`: the browser ended by itself, and the client still has the page. `GONE`: nobody has it any more.
typedef enum { LIVE, LOST, GONE } Life;
typedef struct Slot {
    struct Slot *next;
    uint32_t slot;
    Life life;
    bool is_taken; // By the client. A popup speaks before that.
    bool is_shown;
    Place place;
    char *update;
    uint32_t update_size;
    Heard heard;
    Frames *shared;
    size_t room; // For the pixels of one frame.
    uint32_t own; // The frame that is ours to read.
    bool has_frame;
    // The session of its proxy, to open it again.
    uint8_t *session;
    size_t session_size;
    // Of a popup that prints before the client has taken it: what SAY_PRINTS had.
    uint8_t *print;
    size_t print_size;
} Slot;
static Slot *slots;
static struct {
    pid_t process;
    int socket;
    uint8_t *heard; // What came and isn't a whole message yet.
    size_t size, room;
    int files[MOST_FILES]; // That came with it, the oldest first.
    uint32_t file_count;
    int end; // With which it ended.
} browser = {.socket = -1};

static Slot *find(uint32_t slot) {
    Slot *s = slots;
    while (s && s->slot != slot) s = s->next;
    return s;
}
static Slot *find_or_add(uint32_t slot) {
    Slot *s = find(slot);
    if (s || !(s = calloc(1, sizeof *s))) return s;
    *s = (Slot){.next = slots, .slot = slot, .place = {.width = FIRST_WIDTH, .height = FIRST_HEIGHT, .scale = 1}};
    return slots = s;
}

static bool send_all(const void *bytes, size_t size) {
    for (ssize_t done; size; size -= (size_t)done, bytes = (const uint8_t *)bytes + done) {
        done = send(browser.socket, bytes, size, MSG_NOSIGNAL | MSG_DONTWAIT);
        if (done >= 0) continue;
        struct pollfd room = {.fd = browser.socket, .events = POLLOUT};
        done = 0;
        // Its listener always reads. One that doesn't for so long is stuck, and nobody waits for that again and again.
        if (errno == EINTR || (errno == EAGAIN && poll(&room, 1, LONGEST_SEND_MS) > 0)) continue;
        shutdown(browser.socket, SHUT_RDWR);
        return false;
    }
    return true;
}
static bool tell(uint32_t slot, int32_t kind, const void *head, size_t head_size, const void *bytes, size_t size) {
    const Head about = {slot, kind, (uint32_t)(head_size + size)};
    return browser.socket >= 0 && send_all(&about, sizeof about) && send_all(head, head_size) && send_all(bytes, size);
}

// ---- The pictures

static uint8_t *pixels_of(const Slot *s, uint32_t frame) { return (uint8_t *)s->shared + FRAMES_ROOM + frame * s->room; }
static void drop_sheet(Slot *s) {
    if (s->shared) munmap(s->shared, FRAMES_ROOM + FRAMES * s->room);
    s->shared = NULL;
    s->has_frame = false;
}
// Takes the file.
static void take_sheet(Slot *s, const Sheet *sheet, int file) {
    struct stat is;
    const size_t whole = FRAMES_ROOM + FRAMES * (size_t)sheet->room;
    const bool fits = file >= 0 && fstat(file, &is) == 0 && (size_t)is.st_size >= whole;
    void *at = fits ? mmap(NULL, whole, PROT_READ | PROT_WRITE, MAP_SHARED, file, 0) : MAP_FAILED;
    if (file >= 0) close(file);
    drop_sheet(s);
    if (at == MAP_FAILED) return;
    s->shared = at;
    s->room = sheet->room;
    s->own = 2;
}
// The newest frame becomes ours. False if there is none since the last one.
static bool turn(Slot *s) {
    if (!s->shared || !(atomic_load(&s->shared->middle) & FRESH)) return false;
    s->own = atomic_exchange(&s->shared->middle, s->own) & ~(uint32_t)FRESH;
    return s->has_frame = s->own < FRAMES;
}
static bool frame_in(const Slot *s, Frame *out) {
    if (!s->has_frame) return false;
    *out = s->shared->frames[s->own];
    const size_t size = (size_t)out->width * out->height * 4;
    return out->width && out->height && out->width <= 16384 && out->height <= 16384 && size <= s->room;
}

// ---- What the window tells a page

static void now_lies(void *guest, uint32_t width, uint32_t height, float scale, float each_second) {
    Slot *s = guest;
    s->place = (Place){.width = (int32_t)width, .height = (int32_t)height, .scale = scale, .each_second = each_second};
    tell(s->slot, ASK_SIZE, &s->place, sizeof s->place, NULL, 0);
}
static void now_shows(void *guest, bool shows) {
    const uint8_t is = shows;
    tell(((Slot *)guest)->slot, ASK_SEEN, &is, 1, NULL, 0);
}
static bool now_draws(void *guest, bool anew, GuestPicture *out) {
    Slot *s = guest;
    const bool is_new = turn(s);
    Frame f;
    if (!(is_new || anew) || !frame_in(s, &f)) return false;
    // It is the other side that wrote it, and no number of it may lead outside.
    const GuestPart c = f.changed;
    const bool is_part = c.x >= 0 && c.y >= 0 && c.width >= 0 && c.height >= 0 && (int64_t)c.x + c.width <= f.width && (int64_t)c.y + c.height <= f.height;
    *out = (GuestPicture){.pixels = pixels_of(s, s->own), .width = f.width, .height = f.height, .row = f.width * 4, .x = f.x, .y = f.y,
                          .changed = is_part && !anew ? c : (GuestPart){0, 0, (int32_t)f.width, (int32_t)f.height}};
    return true;
}
static void now_points(void *guest, const GuestPointer *what) { tell(((Slot *)guest)->slot, ASK_POINTER, what, sizeof *what, NULL, 0); }
static void now_touches(void *guest, const GuestFinger *what) { tell(((Slot *)guest)->slot, ASK_TOUCH, what, sizeof *what, NULL, 0); }
static void now_presses(void *guest, const GuestKey *key) { tell(((Slot *)guest)->slot, ASK_KEY, key, sizeof *key, NULL, 0); }
static void now_types(void *guest, const char *text, size_t size) { tell(((Slot *)guest)->slot, ASK_TYPE, NULL, 0, text, size); }
static void now_marks(void *guest, const char *text, size_t size, int32_t from, int32_t to) {
    const Marked marked = {from, to};
    tell(((Slot *)guest)->slot, ASK_MARK, &marked, sizeof marked, text, size);
}
static void now_has_keyboard(void *guest, bool has) {
    const uint8_t is = has;
    tell(((Slot *)guest)->slot, ASK_KEYBOARD, &is, 1, NULL, 0);
}
static void tell_copy(uint32_t slot, int32_t kind, const GuestCopy *copy) {
    const Copied about = {.text = (uint32_t)copy->text_size, .html = (uint32_t)copy->html_size, .png = (uint32_t)copy->png_size};
    const Head head = {slot, kind, (uint32_t)(sizeof about + copy->text_size + copy->html_size + copy->png_size)};
    if (browser.socket >= 0 && send_all(&head, sizeof head) && send_all(&about, sizeof about) && send_all(copy->text, copy->text_size) &&
        send_all(copy->html, copy->html_size)) send_all(copy->png, copy->png_size);
}
static void now_finds(void *guest, const GuestCopy *copy) { tell_copy(((Slot *)guest)->slot, ASK_CLIPBOARD, copy); }
static void now_pastes(void *guest, const GuestCopy *selected) { tell_copy(((Slot *)guest)->slot, ASK_PASTE, selected); }
static void now_drags(void *guest, const GuestDrag *over, const GuestLoad *load) {
    GuestLoad l = load ? *load : (GuestLoad){0};
    // The browser takes no longer message, and no page wants so much text.
    if (l.text_size > MOST_TEXT) l.text_size = 0;
    if (l.html_size > MOST_TEXT) l.html_size = 0;
    const Dragged about = {*over, {(uint32_t)l.text_size, (uint32_t)l.html_size, (uint32_t)l.link_size, (uint32_t)l.files_size}};
    const Head head = {((Slot *)guest)->slot, ASK_DRAG, (uint32_t)(sizeof about + l.text_size + l.html_size + l.link_size + l.files_size)};
    if (browser.socket >= 0 && send_all(&head, sizeof head) && send_all(&about, sizeof about) && send_all(l.text, l.text_size) &&
        send_all(l.html, l.html_size) && send_all(l.link, l.link_size)) send_all(l.files, l.files_size);
}
static void now_lent(void *guest, uint32_t way, float x, float y) {
    const LentEnd end = {way, x, y};
    tell(((Slot *)guest)->slot, ASK_LENT, &end, sizeof end, NULL, 0);
}
static void now_prints(void *guest, uint32_t number, const GuestPrint *how) {
    const PrintAnswer answer = {number, *how};
    tell(((Slot *)guest)->slot, ASK_PRINT, &answer, sizeof answer, NULL, 0);
}
static const GuestCalls calls = {
    .lies = now_lies, .shows = now_shows, .draws = now_draws, .points = now_points, .touches = now_touches, .presses = now_presses, .types = now_types, .marks = now_marks,
    .has_keyboard = now_has_keyboard, .finds = now_finds, .pastes = now_pastes, .drags = now_drags, .lent = now_lent, .prints = now_prints,
};

// ---- What the browser says

static void drop_gone(void) {
    for (Slot **at = &slots; *at;) {
        Slot *s = *at;
        // The client still has to hear the last news of one that it took.
        if (s->life != GONE || (s->update && s->is_taken)) { at = &s->next; continue; }
        *at = s->next;
        guest_leaves(s->slot);
        drop_sheet(s);
        free(s->update);
        forget_said(&s->heard);
        free(s->session);
        free(s->print);
        free(s);
    }
}
static void keep_update(Slot *s, const uint8_t *bytes, uint32_t size) {
    char *copy = malloc(size ? size : 1);
    if (!copy) return;
    memcpy(copy, bytes, size);
    free(s->update);
    s->update = copy;
    s->update_size = size;
}
static void copied(const uint8_t *bytes, size_t size) {
    Copied about;
    if (size < sizeof about) return;
    memcpy(&about, bytes, sizeof about);
    const uint8_t *text = bytes + sizeof about;
    if ((uint64_t)about.text + about.html + about.png != size - sizeof about) return;
    const GuestCopy copy = {.text = text, .html = text + about.text, .png = text + about.text + about.html, .text_size = about.text, .html_size = about.html, .png_size = about.png};
    // The browser has one clipboard for all its pages.
    for (const Slot *s = slots; s; s = s->next) if (s->life == LIVE && s->is_taken) { guest_copies(s->slot, &copy); return; }
}
static void lends(Slot *s, const uint8_t *bytes, size_t size) {
    Lending l;
    char name[256] = "";
    if (size < sizeof l) return;
    memcpy(&l, bytes, sizeof l);
    const uint8_t *text = bytes + sizeof l, *html = text + l.load.text, *link = html + l.load.html, *called = link + l.load.link, *content = called + l.name;
    const uint64_t parts = (uint64_t)l.load.text + l.load.html + l.load.link + l.name + l.bytes, pixels = (uint64_t)l.width * l.height * 4;
    const bool is_whole = l.width <= 16384 && l.height <= 16384 && parts + pixels == size - sizeof l && l.name < sizeof name;
    if (is_whole) memcpy(name, called, l.name);
    const GuestLoan loan = {
        .ways = l.ways, .load = {.text = text, .html = html, .link = link, .text_size = l.load.text, .html_size = l.load.html, .link_size = l.load.link},
        .name = name, .bytes = content, .size = l.bytes, .picture = pixels ? content + l.bytes : NULL, .width = l.width, .height = l.height, .x = l.x, .y = l.y,
    };
    if (!is_whole || !guest_lends(s->slot, &loan)) now_lent(s, 0, 0, 0);
}
// Opening can take a while, as another program has to start.
typedef struct { bool shows; size_t size; uint8_t path[]; } Outside;
static void *go_outside(void *context) {
    Outside *o = context;
    (void)(o->shows ? blood_linux_show_outside(o->path, o->size) : blood_linux_open_outside(o->path, o->size));
    free(o);
    return NULL;
}
static void open_outside(const uint8_t *path, size_t size, bool shows) {
    Outside *o = malloc(sizeof *o + size);
    pthread_t thread;
    if (!o) return;
    *o = (Outside){.shows = shows, .size = size};
    memcpy(o->path, path, size);
    if (pthread_create(&thread, NULL, go_outside, o) == 0) pthread_detach(thread);
    else free(o);
}
// The caller frees it.
static char *title_in(const uint8_t *bytes, size_t size) {
    char *title = malloc(size + 1);
    if (!title) return NULL;
    memcpy(title, bytes, size);
    title[size] = 0;
    return title;
}
static void prints(const Slot *s, const uint8_t *bytes, size_t size) {
    PrintQuestion q;
    if (size < sizeof q) return;
    memcpy(&q, bytes, sizeof q);
    char *title = title_in(bytes + sizeof q, size - sizeof q);
    if (title) guest_prints(s->slot, q.number, title, &q.usual, q.has_selected);
    free(title);
}
static void keep_print(Slot *s, const uint8_t *bytes, size_t size) {
    free(s->print);
    s->print = malloc(size ? size : 1);
    s->print_size = s->print ? size : 0;
    if (s->print) memcpy(s->print, bytes, size);
}
static void printed(const uint8_t *bytes, size_t size, int file) {
    uint32_t number;
    char *title = size >= sizeof number ? title_in(bytes + sizeof number, size - sizeof number) : NULL;
    if (title) guest_printed(*(uint32_t *)memcpy(&number, bytes, sizeof number), title, file);
    else close(file);
    free(title);
}
static void take_message(Head about, const uint8_t *bytes) {
    int file = -1;
    if ((about.kind == SAY_SHEET || about.kind == SAY_PRINTED) && browser.file_count) {
        file = browser.files[0];
        memmove(browser.files, browser.files + 1, --browser.file_count * sizeof *browser.files);
    }
    if (about.kind == SAY_PRINTED) { if (file >= 0) printed(bytes, about.size, file); return; }
    if (about.kind == SAY_CLIPBOARD) { copied(bytes, about.size); return; }
    if (about.kind == SAY_OPEN_FILE || about.kind == SAY_SHOW_FILE) { open_outside(bytes, about.size, about.kind == SAY_SHOW_FILE); return; }
    Slot *s = about.kind == SAY_GONE ? find(about.slot) : find_or_add(about.slot);
    GuestKey key;
    GuestCaret caret;
    GuestGrips grips;
    int32_t cursor;
    uint32_t way;
    Sheet sheet;
    if (!s) { if (file >= 0) close(file); return; }
    switch (about.kind) {
    case SAY_UPDATE: keep_update(s, bytes, about.size); break;
    case SAY_GONE: s->life = GONE; break;
    case SAY_HEARD: keep_said(&s->heard, bytes, about.size); break;
    case SAY_SHEET: if (about.size == sizeof sheet) take_sheet(s, memcpy(&sheet, bytes, sizeof sheet), file); break;
    case SAY_FRAME: guest_redraws(s->slot); break;
    case SAY_KEY: if (about.size == sizeof key) guest_returns_key(s->slot, memcpy(&key, bytes, sizeof key)); break;
    case SAY_CURSOR: if (about.size == sizeof cursor) guest_points_as(s->slot, (GuestCursor)*(int32_t *)memcpy(&cursor, bytes, sizeof cursor)); break;
    case SAY_TAKES: if (about.size == sizeof way) guest_takes(s->slot, *(uint32_t *)memcpy(&way, bytes, sizeof way)); break;
    case SAY_LENDS: lends(s, bytes, about.size); break;
    case SAY_PRINTS: if (s->is_taken) prints(s, bytes, about.size); else keep_print(s, bytes, about.size); break;
    case SAY_SELECTED: guest_selects(s->slot, (const char *)bytes, about.size); break;
    case SAY_GRIPS: if (about.size == sizeof grips) guest_grips(s->slot, memcpy(&grips, bytes, sizeof grips)); break;
    case SAY_CARET: if (about.size == sizeof caret) guest_writes_at(s->slot, memcpy(&caret, bytes, sizeof caret)); break;
    default: break;
    }
}
// Such a page can't do anything any more, but the person can load it again.
static void lose(Slot *s) {
    char told[64];
    const int size = snprintf(told, sizeof told, "{\"error\":%d,\"back\":0,\"forward\":0}", browser.end == EXIT_NO_SANDBOX ? NO_SANDBOX_ERROR : CRASHED_ERROR);
    keep_update(s, (const uint8_t *)told, (uint32_t)size);
    guest_stops_printing(s->slot);
    s->life = LOST;
}
static int wait_for(pid_t process) {
    int status = 0;
    pid_t done;
    while ((done = waitpid(process, &status, 0)) < 0 && errno == EINTR) {}
    return done == process && WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}
static void close_ear(void) {
    guests_listen(-1, NULL);
    if (browser.socket >= 0) close(browser.socket);
    for (uint32_t i = 0; i < browser.file_count; i++) close(browser.files[i]);
    browser.socket = -1;
    browser.file_count = 0;
    browser.size = 0;
}
static void has_ended(void) {
    close_ear();
    // It closed its end, so it is on its way out.
    browser.end = browser.process ? wait_for(browser.process) : 0;
    browser.process = 0;
    for (Slot *s = slots; s; s = s->next) if (s->life == LIVE) lose(s);
    guests_wake();
}
static void handle_heard(void) {
    size_t at = 0;
    bool has_news = false;
    for (Head about; browser.size - at >= sizeof about;) {
        memcpy(&about, browser.heard + at, sizeof about);
        if (browser.size - at - sizeof about < about.size) break;
        take_message(about, browser.heard + at + sizeof about);
        has_news = has_news || about.kind == SAY_UPDATE || about.kind == SAY_HEARD || about.kind == SAY_GONE;
        at += sizeof about + about.size;
    }
    memmove(browser.heard, browser.heard + at, browser.size -= at);
    if (has_news) guests_wake();
}
static bool make_room(void) {
    Head about = {0};
    if (browser.size >= sizeof about) memcpy(&about, browser.heard, sizeof about);
    if (about.size > MOST_MESSAGE) return false;
    size_t need = sizeof about + about.size;
    if (need < 1 << 16) need = 1 << 16;
    if (need <= browser.size) need = browser.size + (1 << 16);
    if (need <= browser.room) return true;
    uint8_t *grown = realloc(browser.heard, need);
    if (!grown) return false;
    browser.heard = grown;
    browser.room = need;
    return true;
}
static void keep_files(struct msghdr *message) {
    for (struct cmsghdr *with = CMSG_FIRSTHDR(message); with; with = CMSG_NXTHDR(message, with)) {
        if (with->cmsg_level != SOL_SOCKET || with->cmsg_type != SCM_RIGHTS) continue;
        for (size_t i = 0; i < (with->cmsg_len - CMSG_LEN(0)) / sizeof(int); i++) {
            int file;
            memcpy(&file, CMSG_DATA(with) + i * sizeof file, sizeof file);
            if (browser.file_count < MOST_FILES) browser.files[browser.file_count++] = file;
            else close(file);
        }
    }
}
static void hear(void) {
    while (browser.socket >= 0) {
        if (!make_room()) { has_ended(); return; }
        union { struct cmsghdr head; char room[CMSG_SPACE(MOST_FILES * sizeof(int))]; } control;
        struct iovec part = {browser.heard + browser.size, browser.room - browser.size};
        struct msghdr message = {.msg_iov = &part, .msg_iovlen = 1, .msg_control = &control, .msg_controllen = sizeof control};
        const ssize_t done = recvmsg(browser.socket, &message, MSG_DONTWAIT | MSG_CMSG_CLOEXEC);
        if (done < 0 && errno == EINTR) continue;
        if (done < 0 && errno == EAGAIN) return;
        if (done <= 0) { has_ended(); return; }
        keep_files(&message);
        browser.size += (size_t)done;
        handle_heard();
    }
}

// ---- The program

// The switches for what stays after the end, or empty.
static char kept[sizeof PROFILE_SWITCH + PATH_ROOM], kept_cache[sizeof CACHE_SWITCH + PATH_ROOM];
static bool is_scripted(void) {
    char words[PATH_ROOM];
    FILE *f = fopen("/proc/self/cmdline", "re");
    const size_t size = f ? fread(words, 1, sizeof words - 1, f) : 0;
    if (f) fclose(f);
    words[size] = 0;
    for (size_t at = 0; at < size; at += strlen(words + at) + 1) if (!strcmp(words + at, "--headless")) return true;
    return false;
}
// Chromium keeps the pictures of the pages in this memory. A container often has 64 MB of it, which a few pages fill, and then
// a page goes on showing what it showed before. Chromium can use ordinary files for them, which is a little slower.
enum { LEAST_SHARED_MB = 512 };
static bool has_shared_memory(void) {
    struct statvfs room;
    return statvfs("/dev/shm", &room) == 0 && (uint64_t)room.f_bavail * room.f_frsize >= (uint64_t)LEAST_SHARED_MB << 20;
}
static uint8_t is_dark;
static bool launch(int theirs) {
    static const char name[] = "/" BROWSER_FOLDER "/" BROWSER_PROGRAM;
    char program[PATH_ROOM], number[sizeof SOCKET_SWITCH + 16];
    const ssize_t size = readlink("/proc/self/exe", program, sizeof program - sizeof name);
    if (size <= 0) return false;
    program[size] = 0;
    strcpy(strrchr(program, '/'), name);
    snprintf(number, sizeof number, SOCKET_SWITCH "%d", 3);
    // The switches of mac/page.m, and then those that Linux needs: no display at all, which the client has, no dialog that
    // nobody could see, a store of passwords that asks nobody, and the way to the GPU that works without a display.
    char *words[20] = {
        program, number, "--disable-background-networking", "--disable-component-update", "--no-first-run", "--disable-auto-reload",
        "--disable-chrome-login-prompt", "--disable-quic", "--ozone-platform=headless", "--password-store=basic", "--use-angle=gl-egl",
    };
    size_t count = 0;
    while (words[count]) count++;
    if (is_scripted()) words[count++] = TRIAL_SWITCH;
    if (!has_shared_memory()) words[count++] = "--disable-dev-shm-usage";
    // A page that hears only once it is there what the app looks like is as the desktop for a moment when another one takes
    // its place, which flashes. So Chromium starts with it if somebody chose something else in the app.
    if (is_dark != guests_have_dark_desktop()) words[count++] = is_dark ? "--force-dark-mode" : "--force-light-mode";
    // Many pages look for this before they listen to fingers.
    if (guests_feel_fingers()) words[count++] = "--touch-events=enabled";
    // A finger that rests on a link or a picture opens its menu. As a drag it could go nowhere, and then no menu came. And
    // a print service of its own never gives us the pages.
    words[count++] = "--disable-features=TouchDragAndDrop,EnableOopPrintDrivers";
    if (*kept) words[count++] = kept;
    if (*kept_cache) words[count++] = kept_cache;
    posix_spawn_file_actions_t files;
    posix_spawnattr_t how;
    sigset_t usual, none;
    (void)posix_spawn_file_actions_init(&files);
    (void)posix_spawn_file_actions_adddup2(&files, theirs, 3);
    (void)posix_spawnattr_init(&how);
    (void)sigemptyset(&none);
    (void)sigemptyset(&usual);
    (void)sigaddset(&usual, SIGPIPE);
    (void)sigaddset(&usual, SIGTERM);
    (void)posix_spawnattr_setsigmask(&how, &none);
    (void)posix_spawnattr_setsigdefault(&how, &usual);
    (void)posix_spawnattr_setflags(&how, POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF);
    const bool is_started = posix_spawn(&browser.process, program, &files, &how, words, environ) == 0;
    if (!is_started) browser.process = 0;
    (void)posix_spawnattr_destroy(&how);
    (void)posix_spawn_file_actions_destroy(&files);
    return is_started;
}
static bool start_browser(void) {
    int pair[2];
    if (browser.socket >= 0) return true;
    if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, pair)) return false;
    // A number that stays what it is while the file of the same number becomes the socket.
    const int theirs = fcntl(pair[1], F_DUPFD_CLOEXEC, 10);
    close(pair[1]);
    browser.socket = pair[0];
    browser.end = 0;
    const bool is_started = theirs >= 0 && launch(theirs);
    if (theirs >= 0) close(theirs);
    if (is_started) {
        guests_listen(browser.socket, hear);
        tell(0, ASK_DARK, &is_dark, 1, NULL, 0);
    } else close_ear();
    return is_started;
}

// ---- What native.blood asks

void web_prepare(void) {}
void web_keep(const uint8_t *folder, size_t length, const uint8_t *cache, size_t size) {
    if (length >= PATH_ROOM || size >= PATH_ROOM) return;
    snprintf(kept, sizeof kept, PROFILE_SWITCH "%.*s", (int)length, (const char *)folder);
    snprintf(kept_cache, sizeof kept_cache, CACHE_SWITCH "%.*s", (int)size, (const char *)cache);
}
int32_t web_start(void) { return start_browser(); }
void web_dark(int32_t is) {
    is_dark = is != 0;
    tell(0, ASK_DARK, &is_dark, 1, NULL, 0);
}

static bool ask_open(const Slot *s, const uint8_t *url, size_t length) {
    const Opening opening = {.place = s->place, .address_size = (uint32_t)length};
    const size_t whole = sizeof opening + length + s->session_size;
    uint8_t *bytes = malloc(whole);
    if (!bytes) return false;
    memcpy(bytes, &opening, sizeof opening);
    memcpy(bytes + sizeof opening, url, length);
    if (s->session_size) memcpy(bytes + sizeof opening + length, s->session, s->session_size);
    const bool is_sent = tell(s->slot, ASK_OPEN, NULL, 0, bytes, whole);
    free(bytes);
    return is_sent;
}
uint64_t web_open(uint32_t slot, const uint8_t *url, size_t length, const uint8_t *proxy, size_t size) {
    drop_gone();
    if (!start_browser()) return 0;
    Slot *s = find_or_add(slot);
    if (!s) return 0;
    s->is_taken = true;
    if (!length) return tell(slot, ASK_ADOPT, &s->place, sizeof s->place, NULL, 0);
    if (size && !s->session && (s->session = malloc(size))) memcpy(s->session, proxy, s->session_size = size);
    return ask_open(s, url, length);
}
void web_release(uint64_t view) { (void)view; }
int32_t web_attach(uint64_t host, uint32_t slot, uint64_t view) {
    Slot *s = find(slot);
    if (!view) {
        guest_leaves(slot);
        if (s) s->is_taken = false;
        return 0;
    }
    if (!s || !guest_arrives(host, slot, &calls, s)) return 0;
    if (s->print) {
        prints(s, s->print, s->print_size);
        free(s->print);
        s->print = NULL;
    }
    return 1;
}
int32_t web_transfer(uint32_t slot, uint64_t from, uint64_t to) {
    (void)from;
    Slot *s = find(slot);
    return s && guest_arrives(to, slot, &calls, s);
}
// A page that lost its browser. Only going somewhere brings it back.
static void act_on_lost(Slot *s, int32_t action, const uint8_t *text, size_t length) {
    if (action == ACTION_CLOSE) s->life = GONE;
    if (action != ACTION_VISIT) return;
    drop_sheet(s);
    s->life = LIVE;
    if (!start_browser() || !ask_open(s, text, length)) lose(s);
    guests_wake();
}
void web_action(uint32_t slot, int32_t action, const uint8_t *text, size_t length) {
    Slot *s = find(slot);
    if (s && s->life == LOST) { act_on_lost(s, action, text, length); return; }
    if (action == ACTION_SHOW) guest_appears(slot);
    else if (action == ACTION_FOCUS || action == ACTION_LEAVE) guest_has_keyboard(slot, action == ACTION_FOCUS);
    else tell(slot, action, NULL, 0, text, length);
}
uint64_t web_take(uint32_t slot, uint8_t *out, size_t capacity) {
    Slot *s = find(slot);
    const uint32_t size = s && s->update ? s->update_size : 0;
    if (!size) return 0;
    if (size <= capacity) memcpy(out, s->update, size);
    free(s->update);
    s->update = NULL;
    tell(slot, ASK_MORE, NULL, 0, NULL, 0);
    return size;
}
uint64_t web_heard(uint32_t slot, uint8_t *out, size_t capacity) {
    Slot *s = find(slot);
    return s ? take_said(&s->heard, out, capacity) : 0;
}
// The window draws the page itself, so nothing has to be copied for a picture of it.
uint32_t web_live(uint32_t slot, uint32_t *width, uint32_t *height, double *scale, uint32_t *background) {
    Slot *s = find(slot);
    Frame f;
    if (!s) return 0;
    // The window takes it too, as one that is new to it.
    if (!s->has_frame && turn(s)) guest_redraws(slot);
    if (!frame_in(s, &f)) return 0;
    const uint8_t *first = pixels_of(s, s->own);
    *width = f.width;
    *height = f.height;
    *background = (uint32_t)first[2] << 16 | (uint32_t)first[1] << 8 | first[0];
    return guest_image(slot, scale);
}
uint64_t web_pixels(uint32_t slot, uint8_t *out, size_t capacity, uint32_t *width, uint32_t *height, double *scale) {
    (void)slot; (void)out; (void)capacity; (void)width; (void)height; (void)scale;
    return 0;
}
static uint64_t now_ms(void) {
    struct timespec at;
    (void)clock_gettime(CLOCK_MONOTONIC, &at);
    return (uint64_t)at.tv_sec * 1000 + (uint64_t)at.tv_nsec / 1000000;
}
static bool has_live_page(void) {
    const Slot *s = slots;
    while (s && s->life != LIVE) s = s->next;
    return s;
}
void web_stop(void) {
    if (browser.socket < 0) return;
    tell(0, ASK_END, NULL, 0, NULL, 0);
    // The rest takes the browser a few seconds, which nobody has to wait for. It ends itself if it can't.
    const uint64_t until = now_ms() + LONGEST_END_MS;
    for (uint64_t now; browser.socket >= 0 && has_live_page() && (now = now_ms()) < until;) {
        struct pollfd on = {.fd = browser.socket, .events = POLLIN};
        if (poll(&on, 1, (int)(until - now)) > 0) hear();
    }
    close_ear();
}
