// The browser on Linux as the client uses it: page.c with its real program beside it, and this test in place of a window.
// Needs nothing from the network, and no display. test.sh builds and runs it.
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <assert.h>
#include <poll.h>
#include <pthread.h>
#include <semaphore.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "../protocol.h"

extern void web_keep(const uint8_t *profile, size_t length, const uint8_t *cache, size_t size);
extern void web_dark(int32_t is);
extern int32_t web_start(void);
extern uint64_t web_open(uint32_t slot, const uint8_t *url, size_t length, const uint8_t *proxy, size_t size);
extern int32_t web_attach(uint64_t host, uint32_t slot, uint64_t view);
extern void web_action(uint32_t slot, int32_t action, const uint8_t *text, size_t length);
extern uint64_t web_take(uint32_t slot, uint8_t *out, size_t capacity);
extern uint64_t web_heard(uint32_t slot, uint8_t *out, size_t capacity);
extern uint32_t web_live(uint32_t slot, uint32_t *width, uint32_t *height, double *scale, uint32_t *background);
extern void web_stop(void);

enum { PATIENCE_MS = 20000, WIDTH = 640, HEIGHT = 480, MOST = 13 };
static uint64_t now_ms(void) {
    struct timespec at;
    clock_gettime(CLOCK_MONOTONIC, &at);
    return (uint64_t)at.tv_sec * 1000 + (uint64_t)at.tv_nsec / 1000000;
}

// ---- The window

static struct { const GuestCalls *calls; void *self; } guests[MOST];
static struct { int file; void (*ready)(void); } ear = {.file = -1};
static GuestKey returned;
static GuestCaret caret;
static char copied[256];
bool guest_arrives(uint64_t host, uint32_t slot, const GuestCalls *calls, void *guest) {
    (void)host;
    guests[slot].calls = calls;
    guests[slot].self = guest;
    calls->lies(guest, WIDTH, HEIGHT, 1, 60);
    calls->shows(guest, true);
    return true;
}
void guest_leaves(uint32_t slot) { guests[slot].calls = NULL; }
void guest_appears(uint32_t slot) { (void)slot; }
void guest_redraws(uint32_t slot) { (void)slot; }
uint32_t guest_image(uint32_t slot, double *scale) { *scale = 1; return slot; }
void guest_has_keyboard(uint32_t slot, bool has) { guests[slot].calls->has_keyboard(guests[slot].self, has); }
void guest_returns_key(uint32_t slot, const GuestKey *key) { (void)slot; returned = *key; }
void guest_points_as(uint32_t slot, GuestCursor cursor) { (void)slot; (void)cursor; }
void guest_writes_at(uint32_t slot, const GuestCaret *at) { (void)slot; caret = *at; }
void guest_copies(uint32_t slot, const GuestCopy *copy) {
    (void)slot;
    snprintf(copied, sizeof copied, "%.*s", (int)copy->text_size, (const char *)copy->text);
}
static char selected[256];
void guest_selects(uint32_t slot, const char *text, size_t size) { (void)slot; snprintf(selected, sizeof selected, "%.*s", (int)size, text); }
static uint32_t taken;
void guest_takes(uint32_t slot, uint32_t way) { (void)slot; taken = way; }
static struct { uint32_t ways, width, height, bytes; char text[64], name[64]; } loan;
bool guest_lends(uint32_t slot, const GuestLoan *is) {
    (void)slot;
    loan = (typeof(loan)){.ways = is->ways, .width = is->width, .height = is->height, .bytes = (uint32_t)is->size};
    snprintf(loan.text, sizeof loan.text, "%.*s", (int)is->load.text_size, (const char *)is->load.text);
    snprintf(loan.name, sizeof loan.name, "%s", is->name);
    return true;
}
static struct { uint32_t slot, number, times, has_selected; GuestPaper usual; char title[64]; } paper;
void guest_prints(uint32_t slot, uint32_t number, const char *title, const GuestPaper *usual, bool has_selected) {
    paper = (typeof(paper)){.slot = slot, .number = number, .times = paper.times + 1, .has_selected = has_selected, .usual = *usual};
    snprintf(paper.title, sizeof paper.title, "%s", title);
}
static struct { uint32_t number, times; char title[64], pdf[1 << 16]; size_t size; } sheets;
void guest_printed(uint32_t number, const char *title, int file) {
    sheets.number = number;
    sheets.times++;
    snprintf(sheets.title, sizeof sheets.title, "%s", title);
    const ssize_t size = read(file, sheets.pdf, sizeof sheets.pdf);
    sheets.size = size > 0 ? (size_t)size : 0;
    close(file);
}
void guest_stops_printing(uint32_t slot) { (void)slot; }
void guests_listen(int file, void (*ready)(void)) { ear.file = file; ear.ready = ready; }
void guests_wake(void) {}
bool guests_have_dark_desktop(void) { return false; }
bool guests_feel_fingers(void) { return true; }
uint64_t blood_linux_open_outside(const uint8_t *what, uint64_t len) { (void)what; return len; }
uint64_t blood_linux_show_outside(const uint8_t *path, uint64_t len) { (void)path; return len; }

static void listen_for(int ms) {
    struct pollfd on = {.fd = ear.file, .events = POLLIN};
    if (poll(&on, 1, ms) > 0 && ear.ready) ear.ready();
}

// A picture of one dot.
#define DOT "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="

// ---- What a page says

// Each page's news since somebody last did something with it, one in a line. Several things can come in one, in any order,
// so whoever waits for one of them after the other finds both.
static struct { char text[1 << 18]; size_t size; } news[MOST];
static const char *said = "";
static void take_news(uint32_t slot) {
    typeof(*news) *n = &news[slot];
    const uint64_t more = web_take(slot, (uint8_t *)n->text + n->size, sizeof n->text - n->size - 2);
    assert(n->size + more < sizeof n->text - 2);
    if (more) n->text[n->size + more] = '\n';
    n->size += more ? more + 1 : 0;
    n->text[n->size] = 0;
}
static void forget(uint32_t slot) {
    take_news(slot);
    news[slot].size = 0;
    *news[slot].text = 0;
}
// Waits until the page says `what`, in the news with `first` or in a later one.
static bool hears_since(uint32_t slot, const char *first, const char *what) {
    said = news[slot].text;
    for (const uint64_t until = now_ms() + PATIENCE_MS; now_ms() < until; listen_for(50)) {
        take_news(slot);
        const char *from = strstr(said, first);
        while (from && from > said && from[-1] != '\n') from--;
        if (from && strstr(from, what)) return true;
    }
    fprintf(stderr, "page %u never said %s, but: %.600s\n", slot, what, said);
    return false;
}
static bool hears(uint32_t slot, const char *what) { return hears_since(slot, "", what); }
static int number_of(const char *name) {
    const char *at = strstr(said, name);
    assert(at);
    return atoi(at + strlen(name));
}
static void act(uint32_t slot, int action, const char *text) {
    forget(slot);
    web_action(slot, action, (const uint8_t *)text, strlen(text));
}
static void open_page(uint32_t slot, const char *address) {
    assert(web_open(slot, (const uint8_t *)address, strlen(address), NULL, 0) && web_attach(1, slot, slot));
}
// The color in the corner of each page, which no other one has there. So it says when that page is the one to see. Once
// something that somebody does comes through to the page, it has another one: `TAKES` more.
static uint32_t corner[MOST];
enum { TAKES = 0x080000 };
#define CORNER(green_blue) "<i id=corner title='' style='position:fixed;left:0;top:0;width:4px;height:4px;background:rgb(1," green_blue ")' " \
                           "onclick='event.stopPropagation()' onmousedown='event.preventDefault(); event.stopPropagation(); this.style.background = `rgb(9," green_blue ")`'></i>"
static void go_to(uint32_t slot, const char *page) {
    static uint8_t last;
    char address[4096];
    corner[slot] = 0x010200 | ++last;
    const int size = snprintf(address, sizeof address, "data:text/html,%s" CORNER("2,%u"), page, last, last);
    assert(size < (int)sizeof address);
    act(slot, ACTION_VISIT, address);
}
static void visit(uint32_t slot, const char *page) {
    char own[32];
    go_to(slot, page);
    snprintf(own, sizeof own, "rgb(1,2,%u)", corner[slot] & 0xff);
    // The page before may still have said that it is finished.
    assert(hears_since(slot, own, "\"finished\":true"));
}
static void visit_dark(uint32_t slot) {
    visit(slot, "<script>document.title = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'</script>");
    assert(hears(slot, "\"title\":\"dark\""));
}
#define AS_THE_APP "<style>:root{color-scheme:light dark;background:light-dark(white,black)}</style>"
static uint32_t color_at(uint32_t slot, uint32_t x, uint32_t y) {
    GuestPicture p = {0};
    uint32_t there = 0;
    if (!guests[slot].calls->draws(guests[slot].self, true, &p) || p.width != WIDTH || p.height != HEIGHT) return UINT32_MAX;
    memcpy(&there, p.pixels + (size_t)y * p.row + x * 4, sizeof there);
    return there & 0xffffff;
}
static bool shows_at(uint32_t slot, uint32_t x, uint32_t y, uint32_t color) {
    uint32_t there = UINT32_MAX;
    for (const uint64_t until = now_ms() + PATIENCE_MS; now_ms() < until; listen_for(20)) if ((there = color_at(slot, x, y)) == color) return true;
    fprintf(stderr, "page %u shows %06x at %u,%u, not %06x\n", slot, there, x, y, color);
    return false;
}
static bool shows(uint32_t slot, uint32_t color) { return shows_at(slot, WIDTH / 2, HEIGHT / 2, color); }
// Chromium throws away what somebody does before it shows the page, and for another moment, which is long on a busy
// computer: what lets it through takes another way than the picture. So this presses on the corner until that comes through.
static void wait_for_page(uint32_t slot) {
    GuestPointer on = {.button = GUEST_LEFT, .clicks = 1, .x = 1, .y = 1};
    uint32_t there = UINT32_MAX;
    for (const uint64_t until = now_ms() + PATIENCE_MS; (there = color_at(slot, 1, 1)) != (corner[slot] | TAKES) && now_ms() < until; listen_for(20)) {
        if (there != corner[slot]) continue;
        on.act = GUEST_DOWN;
        on.held = HELD_LEFT;
        guests[slot].calls->points(guests[slot].self, &on);
        on.act = GUEST_UP;
        on.held = 0;
        guests[slot].calls->points(guests[slot].self, &on);
    }
    if (there != (corner[slot] | TAKES)) fprintf(stderr, "page %u has %06x in its corner, which is %06x until it takes something\n", slot, there, corner[slot]);
    assert(there == (corner[slot] | TAKES));
    forget(slot);
}

// ---- What somebody does

static void point(uint32_t slot, GuestAct act, GuestButton button, uint32_t held) {
    const GuestPointer to = {.act = act, .button = button, .clicks = 1, .held = held, .x = WIDTH / 2.0f, .y = HEIGHT / 2.0f};
    guests[slot].calls->points(guests[slot].self, &to);
}
static void rest(uint32_t slot) {
    wait_for_page(slot);
    point(slot, GUEST_MOVES, GUEST_LEFT, 0);
}
static void click(uint32_t slot, GuestButton button) {
    rest(slot);
    point(slot, GUEST_DOWN, button, button == GUEST_LEFT ? HELD_LEFT : HELD_RIGHT);
    point(slot, GUEST_UP, button, 0);
}
static void drag(uint32_t slot, GuestDragAct act, uint32_t ways, bool is_own, float y, const GuestLoad *load) {
    const GuestDrag over = {.act = act, .ways = ways, .is_own = is_own, .x = WIDTH / 2.0f, .y = y};
    guests[slot].calls->drags(guests[slot].self, &over, load);
}
static bool takes(uint32_t way) {
    for (const uint64_t until = now_ms() + PATIENCE_MS; taken != way && now_ms() < until;) listen_for(20);
    return taken == way;
}
static void drop(uint32_t slot, const GuestLoad *load, const char *title) {
    wait_for_page(slot);
    taken = 0;
    drag(slot, GUEST_DRAG_COMES, GUEST_COPY | GUEST_MOVE, false, HEIGHT / 2.0f, load);
    assert(takes(GUEST_COPY));
    drag(slot, GUEST_DRAG_LANDS, GUEST_COPY | GUEST_MOVE, false, HEIGHT / 2.0f, NULL);
    assert(hears(slot, title));
}
// With the button down, until the page lends what lies there.
static void lift(uint32_t slot) {
    wait_for_page(slot);
    GuestPointer to = {.act = GUEST_MOVES, .clicks = 1, .x = WIDTH / 2.0f, .y = 20};
    loan.ways = 0;
    guests[slot].calls->points(guests[slot].self, &to);
    to.act = GUEST_DOWN;
    to.held = HELD_LEFT;
    guests[slot].calls->points(guests[slot].self, &to);
    to.act = GUEST_MOVES;
    for (const uint64_t until = now_ms() + PATIENCE_MS; !loan.ways && now_ms() < until; listen_for(20)) {
        to.x += 2;
        guests[slot].calls->points(guests[slot].self, &to);
    }
    assert(loan.ways);
}
static void press(uint32_t slot, uint32_t code, uint32_t sym, uint32_t text, uint32_t held) {
    GuestKey key = {.down = 1, .code = code, .sym = sym, .plain = sym, .text = text, .held = held};
    guests[slot].calls->presses(guests[slot].self, &key);
    key.down = 0;
    guests[slot].calls->presses(guests[slot].self, &key);
}
static FILE *children_of(int process) {
    char path[64];
    snprintf(path, sizeof path, "/proc/%d/task/%d/children", process, process);
    return fopen(path, "re");
}
static void end_browser(int how) {
    FILE *f = children_of(getpid());
    int child = 0;
    assert(f && fscanf(f, "%d", &child) == 1 && kill(child, how) == 0);
    fclose(f);
}
// Stops the programs of all pages below `process`, or lets them go on. Says how many there are.
static int signal_pages(int process, int how) {
    FILE *f = children_of(process);
    int count = 0;
    for (int child; f && fscanf(f, "%d", &child) == 1;) {
        char path[64], words[4096];
        snprintf(path, sizeof path, "/proc/%d/cmdline", child);
        FILE *about = fopen(path, "re");
        const size_t size = about ? fread(words, 1, sizeof words, about) : 0;
        if (about) fclose(about);
        if (memmem(words, size, "--type=renderer", 15)) count += kill(child, how) == 0;
        count += signal_pages(child, how);
    }
    if (f) fclose(f);
    return count;
}

// The middle button pastes what somebody selected last, in any program.
static bool writes_as(GuestWriting writing) {
    for (const uint64_t until = now_ms() + PATIENCE_MS; caret.writing != writing && now_ms() < until;) listen_for(20);
    return caret.writing == writing;
}
static bool is_selected(const char *text) {
    for (const uint64_t until = now_ms() + PATIENCE_MS; strcmp(selected, text) && now_ms() < until;) listen_for(20);
    if (strcmp(selected, text)) fprintf(stderr, "selected is \"%s\", not \"%s\"\n", selected, text);
    return !strcmp(selected, text);
}
static void press_at(uint32_t slot, float x, float y, GuestButton button, uint32_t clicks) {
    const uint32_t held = button == GUEST_MIDDLE ? HELD_MIDDLE : HELD_LEFT;
    const GuestPointer down = {.act = GUEST_DOWN, .button = button, .clicks = clicks, .held = held, .x = x, .y = y};
    const GuestPointer up = {.act = GUEST_UP, .button = button, .clicks = clicks, .x = x, .y = y};
    guests[slot].calls->points(guests[slot].self, &down);
    guests[slot].calls->points(guests[slot].self, &up);
}
static void select_things(void) {
    visit(1, "<body style='margin:0;font:60px/200px sans-serif'>Selected<br>words");
    wait_for_page(1);
    press_at(1, 60, 100, GUEST_LEFT, 1);
    press_at(1, 60, 100, GUEST_LEFT, 2);
    assert(is_selected("Selected"));
    // By the keys too, but not what a page selects by itself, and nothing secret.
    press(1, 38, 'a', 0, HELD_CONTROL);
    assert(is_selected("Selected\nwords"));
    visit(1, "<input value=own onselect='document.title = this.value'><script>document.querySelector('input').select()</script>");
    assert(hears(1, "\"title\":\"own\""));
    wait_for_page(1);
    visit(1, "<body style=margin:0><div id=host></div><script>const field = document.createElement('input'); field.type = 'password'; field.value = 'secret'; "
             "field.style = 'font-size:60px;width:100vw'; field.onselect = () => document.title = field.selectionEnd; host.attachShadow({mode: 'closed'}).append(field)</script>");
    wait_for_page(1);
    press_at(1, 60, 30, GUEST_LEFT, 1);
    press(1, 38, 'a', 0, HELD_CONTROL);
    assert(hears(1, "\"title\":\"6\"") && writes_as(GUEST_WRITES_SECRETS));

    const GuestCopy theirs = {.text = (const uint8_t *)"Selected ", .text_size = 9}, copy = {.text = (const uint8_t *)"copied ", .text_size = 7};
    visit(1, "<body style=margin:0><textarea style='width:100vw;height:100vh;box-sizing:border-box;font:60px/200px monospace' "
             "onpaste='trusted = event.isTrusted' oninput='document.title = trusted + this.value'>here</textarea>");
    wait_for_page(1);
    guests[1].calls->pastes(guests[1].self, &theirs);
    press_at(1, 5, 100, GUEST_MIDDLE, 1);
    assert(hears(1, "\"title\":\"trueSelected here\""));
    guests[1].calls->finds(guests[1].self, &copy);
    press(1, 55, 'v', 0, HELD_CONTROL);
    assert(hears(1, "\"title\":\"trueSelected copied here\"") && is_selected("Selected\nwords"));
}

// ---- A machine whose first page says which cookies came with the request, and makes two

// Its first click lets it load something that never comes, and the second one gives it an icon.
static void give_files(const char *path) {
    char reply[256];
    snprintf(reply, sizeof reply, "{\"id\":%d,\"paths\":[\"%s\"]}", number_of("\"files\":{\"id\":"), path);
    forget(1);
    act(1, ACTION_GIVE_FILES, reply);
}
// A file for a page, and a whole folder, of which it hears how the folders in it are called.
static void choose_things(void) {
    char folder[] = "/tmp/page-test-XXXXXX", inside[64], file[96], second[96], title[256];
    assert(mkdtemp(folder));
    snprintf(inside, sizeof inside, "%s/inside", folder);
    snprintf(file, sizeof file, "%s/one.txt", folder);
    snprintf(second, sizeof second, "%s/two.txt", inside);
    assert(mkdir(inside, 0700) == 0);
    const char *files[] = {file, second};
    for (int i = 0; i < 2; i++) {
        FILE *f = fopen(files[i], "we");
        assert(f && fputs("text", f) >= 0 && fclose(f) == 0);
    }
    visit(1, "<body style=margin:0><input type=file style='width:100vw;height:100vh' onchange='document.title = this.files[0].name'>");
    click(1, GUEST_LEFT);
    assert(hears(1, "\"files\":{") && strstr(said, "\"many\":false,\"folder\":false,\"save\":false"));
    give_files(file);
    assert(hears(1, "\"title\":\"one.txt\""));
    // Many pages have the field nowhere, and only click it.
    visit(1, "<body style='margin:0;height:100vh' onclick='i = document.createElement(%22input%22); i.type = %22file%22; i.webkitdirectory = true;"
             " i.onchange = () => document.title = [...i.files].map(f => f.webkitRelativePath).sort().join(); i.click()'>");
    click(1, GUEST_LEFT);
    assert(hears(1, "\"files\":{") && strstr(said, "\"folder\":true"));
    give_files(folder);
    snprintf(title, sizeof title, "\"title\":\"%s/inside/two.txt,%s/one.txt\"", folder + 5, folder + 5);
    assert(hears(1, title));
    // One with a single file, in a form.
    visit(1, "<body style=margin:0><form><input name=f type=file webkitdirectory style='width:100vw;height:100vh'"
             " onchange='document.title = new FormData(this.form).getAll(%22f%22).map(f => f.name).join() + this.files.length'></form>");
    click(1, GUEST_LEFT);
    assert(hears(1, "\"files\":{"));
    give_files(inside);
    assert(hears(1, "\"title\":\"inside/two.txt1\""));
    assert(remove(second) == 0 && remove(inside) == 0 && remove(file) == 0 && remove(folder) == 0);
}

// A field says where it is and what fits in it. The arrow keys choose there, Return takes that and sends no form, and the
// client can take a row too. The page hears of each choice once.
static void suggest_things(void) {
    visit(1, "<body style=margin:0><form onsubmit='document.title = %22sent%22; return false'>"
             "<input list=l style='position:fixed;box-sizing:border-box;left:100px;top:200px;width:300px;height:80px' oninput='document.title = this.value'"
             " onchange='n = (self.n %7C%7C 0) + 1; document.title = this.value + n' onblur='document.title += %22 left%22'></form>"
             "<datalist id=l><option value=Ash label=Tree><option value=Birch><option value=Beech><option value=Off disabled></datalist>");
    wait_for_page(1);
    act(1, ACTION_FOCUS, "");
    click(1, GUEST_LEFT);
    assert(hears(1, "\"suggested\":{\"place\":[100,200,300,80],\"list\":{\"rows\":[{\"value\":\"Ash\",\"label\":\"Tree\"},{\"value\":\"Birch\",\"label\":\"\"},"
                    "{\"value\":\"Beech\",\"label\":\"\"}],\"marked\":-1}}"));
    guests[1].calls->types(guests[1].self, "b", 1);
    assert(hears(1, "\"rows\":[{\"value\":\"Birch\",\"label\":\"\"},{\"value\":\"Beech\",\"label\":\"\"}],\"marked\":-1"));
    press(1, 116, 0xff54, 0, 0);
    press(1, 116, 0xff54, 0, 0);
    assert(hears(1, "\"marked\":1"));
    press(1, 36, 0xff0d, '\r', 0);
    assert(hears(1, "\"rows\":[]") && hears(1, "\"title\":\"Beech1\""));
    press(1, 38, 'a', 0, HELD_CONTROL);
    guests[1].calls->types(guests[1].self, "tre", 3);
    assert(hears(1, "\"rows\":[{\"value\":\"Ash\",\"label\":\"Tree\"}]"));
    act(1, ACTION_TAKE_ROW, "Birch");
    act(1, ACTION_TAKE_ROW, "Ash");
    assert(hears(1, "\"title\":\"Ash2\""));
    forget(1);
    press(1, 111, 0xff52, 0, 0);
    assert(hears(1, "\"rows\":[{\"value\":\"Ash\""));
    forget(1);
    press(1, 9, 0xff1b, 0, 0);
    assert(hears(1, "\"rows\":[]"));
    press(1, 23, 0xff09, '\t', 0);
    assert(hears(1, "\"title\":\"Ash2 left\""));
    // It goes with the field, also at a press beside it.
    forget(1);
    click(1, GUEST_LEFT);
    assert(hears(1, "\"rows\":[{\"value\":\"Ash\""));
    forget(1);
    press_at(1, 500, 400, GUEST_LEFT, 1);
    assert(hears(1, "\"rows\":[]"));
}

static const char slow[] = "<title>Slow</title><body style='margin:0;height:100vh'>" CORNER("1,2") "<script>add = (to, what) => to.insertAdjacentHTML('beforeend', what);"
                           "onclick = () => { onclick = () => add(document.head, `<link rel=icon href='data:image/png;base64," DOT "'>`); add(document.body, '<iframe hidden src=/never>') }</script>";
// The machine has another page too, and keeps it until somebody has seen what comes before it.
static sem_t may_go_on;

// Somebody can write in this one while it still loads that page.
static const char writing[] = "<body style=margin:0><textarea style='width:100vw;height:90vh' oninput='document.title = this.value'></textarea>find me"
                              CORNER("1,3") "<iframe hidden src=/next></iframe>";

// A whole link, which first leads to another place of the same page and then to another page.
static const char document[] = "<body style='margin:0;background:rgb(1,1,1)'><a id=a style='display:block;height:100vh' href='#there'></a>"
                               "<script>onhashchange = () => { document.title = 'moved'; a.href = '/next#part' }</script>" CORNER("1,4");

// The other pages of the machine are all alike, and the tests change their body. So that corner lies beside it, over all.
#define LASTING_CORNER(green_blue) CORNER(green_blue) "<script>corner.style.zIndex = 9; document.documentElement.append(corner)</script>"
enum { MACHINE_CORNER = 0x010105, AGAIN_CORNER = 0x010106 };
#define IS_AGAIN(asked) ((strstr(asked, "GET /again") ? AGAIN_CORNER : MACHINE_CORNER) & 0xff)
static void *attend(void *context) {
    const int client = (int)(intptr_t)context;
    char asked[8192], page[2048], whole[4096];
    const ssize_t size = recv(client, asked, sizeof asked - 1, 0);
    asked[size > 0 ? size : 0] = 0;
    const char *cookies = strcasestr(asked, "\r\ncookie: ");
    cookies = cookies ? cookies + strlen("\r\ncookie: ") : "none\r";
    int length = snprintf(page, sizeof page, "<title>Came with: %.*s</title><style>:root{color-scheme:light dark;background:light-dark(rgb(1,2,3),black)}</style>"
                          "<input autofocus oninput='document.title = this.value'>" LASTING_CORNER("1,%d"), (int)strcspn(cookies, "\r"), cookies,
                          IS_AGAIN(asked), IS_AGAIN(asked));
    if (strstr(asked, "GET /slow")) length = snprintf(page, sizeof page, "%s", slow);
    if (strstr(asked, "GET /writing")) length = snprintf(page, sizeof page, "%s", writing);
    if (strstr(asked, "GET /document")) length = snprintf(page, sizeof page, "%s", document);
    if (strstr(asked, "GET /never")) sleep(60);
    if (strstr(asked, "GET /next")) {
        length = snprintf(page, sizeof page, "<title>Next</title>");
        assert(sem_wait(&may_go_on) == 0);
    }
    const int all = snprintf(whole, sizeof whole,
                             "HTTP/1.1 %s\r\nContent-Type: text/html\r\nContent-Length: %d\r\nConnection: close\r\n"
                             "Set-Cookie: lasting=1; Max-Age=100000\r\nSet-Cookie: session=2\r\n\r\n%s", strstr(asked, "GET /gone") ? "401 Unauthorized" : "200 OK", length, page);
    // Chromium also connects ahead of time, and may ask for nothing.
    if (size > 0) assert(send(client, whole, (size_t)all, MSG_NOSIGNAL) == all);
    close(client);
    return NULL;
}
static void *serve(void *context) {
    const int server = *(int *)context;
    for (intptr_t client; (client = accept4(server, NULL, NULL, SOCK_CLOEXEC)) >= 0;) {
        pthread_t guest;
        assert(pthread_create(&guest, NULL, attend, (void *)client) == 0 && pthread_detach(guest) == 0);
    }
    return NULL;
}
static void visit_machine(uint32_t slot, int port, const char *title) {
    static const char site[] = "http://page.test/";
    char proxy[256];
    snprintf(proxy, sizeof proxy, "{\"machine\":\"one\",\"endpoint\":\"http://127.0.0.1:%d\",\"username\":\"a\",\"password\":\"b\"}", port);
    assert(web_open(slot, (const uint8_t *)site, strlen(site), (const uint8_t *)proxy, strlen(proxy)) && web_attach(1, slot, slot));
    act(slot, ACTION_FOCUS, "");
    assert(hears(slot, "\"finished\":true") && hears(slot, title));
}
// A document moves within itself, and the client opens everything else that somebody clicks.
static void open_document(uint32_t slot, int port) {
    static const char way[] = "{\"document\":true}";
    char address[64];
    snprintf(address, sizeof address, "http://127.0.0.1:%d/document", port);
    assert(web_open(slot, (const uint8_t *)address, strlen(address), (const uint8_t *)way, strlen(way)) && web_attach(1, slot, slot));
    corner[slot] = 0x010104;
    click(slot, GUEST_LEFT);
    assert(hears(slot, "\"title\":\"moved\""));
    click(slot, GUEST_LEFT);
    assert(hears(slot, "\"links\":[") && strstr(said, "/next#part") && shows(slot, 0x010101));
    act(slot, ACTION_CLOSE, "");
    assert(hears(slot, "\"closed\":true"));
}
static int begin_machine(void) {
    struct sockaddr_in at = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
    socklen_t size = sizeof at;
    static int server;
    pthread_t machine;
    assert(sem_init(&may_go_on, 0, 0) == 0);
    server = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    assert(bind(server, (struct sockaddr *)&at, sizeof at) == 0 && listen(server, 8) == 0 && getsockname(server, (struct sockaddr *)&at, &size) == 0);
    assert(pthread_create(&machine, NULL, serve, &server) == 0);
    return ntohs(at.sin_port);
}
// Chromium doesn't say that a page begins when the one before was still loading. The icon of that one goes all the same.
static void leave_loading(uint32_t slot, int port) {
    char address[64];
    snprintf(address, sizeof address, "http://127.0.0.1:%d/slow", port);
    act(slot, ACTION_VISIT, address);
    corner[slot] = 0x010102;
    assert(hears(slot, "\"title\":\"Slow\"") && hears(slot, "\"finished\":true"));
    click(slot, GUEST_LEFT);
    assert(hears(slot, "\"started\":true"));
    snprintf(address, sizeof address, "http://127.0.0.1:%d/next", port);
    act(slot, ACTION_VISIT, address);
    click(slot, GUEST_LEFT);
    assert(hears(slot, "\"icon\":{\"w\":1"));
    assert(sem_post(&may_go_on) == 0);
    assert(hears(slot, "\"title\":\"Next\"") && hears_since(slot, "\"icon\":{\"w\":1", "\"icon\":{\"w\":0") && !strstr(said, "\"started\""));
}
// A search ends with its page. Chromium would begin it again in the next one as soon as that is loaded, and take the keyboard
// from somebody who already writes there.
static void write_after_search(uint32_t slot, int port) {
    char address[64], title[64], letters[11] = "";
    visit(slot, "find me, find me");
    act(slot, ACTION_FIND, "find me");
    assert(hears(slot, "\"matches\":2"));
    snprintf(address, sizeof address, "http://127.0.0.1:%d/writing", port);
    act(slot, ACTION_VISIT, address);
    corner[slot] = 0x010103;
    click(slot, GUEST_LEFT);
    act(slot, ACTION_FOCUS, "");
    for (size_t i = 0; i < sizeof letters - 1; i++) {
        if (i == 1) {
            assert(sem_post(&may_go_on) == 0);
            assert(hears(slot, "\"finished\":true"));
        }
        letters[i] = (char)('a' + i);
        press(slot, 38, (uint32_t)letters[i], (uint32_t)letters[i], 0);
        snprintf(title, sizeof title, "\"title\":\"%s\"", letters);
        assert(hears(slot, title));
    }
    assert(!strstr(news[slot].text, "\"matches\""));
    act(slot, ACTION_FIND_NEXT, "find me");
    assert(hears(slot, "\"matches\":1"));
}
// Who signs in stays signed in, also when the next browser starts right behind the one before, and after a logout, which
// ends all programs at once.
static void stay_signed_in(int port) {
    char folder[] = "/tmp/page-test-XXXXXX", cache[64], command[64];
    assert(mkdtemp(folder));
    snprintf(cache, sizeof cache, "%s/cache", folder);
    web_keep((const uint8_t *)folder, strlen(folder), (const uint8_t *)cache, strlen(cache));
    visit_machine(5, port, "Came with: none");
    // As when somebody closes the tab first. Chromium takes an end with an open page for a crash, and then keeps more.
    act(5, ACTION_CLOSE, "");
    assert(hears(5, "\"closed\":true"));
    web_stop();
    visit_machine(6, port, "Came with: lasting=1; session=2");
    assert(wait(NULL) > 0);
    end_browser(SIGTERM);
    // A page of a browser that ended isn't a closed one.
    assert(hears(6, "\"error\":-1000") && !strstr(said, "\"closed\""));
    visit_machine(7, port, "Came with: lasting=1; session=2");
    web_stop();
    while (wait(NULL) > 0) {}
    snprintf(command, sizeof command, "rm -r '%s'", folder);
    assert(access(cache, F_OK) == 0 && system(command) == 0);
}
// The page of a plugin stays where it began, asks nobody anything, and keeps its own things for itself.
static void visit_guest(uint32_t slot, int port, const char *path, const char *plugin) {
    char address[64], home[64];
    snprintf(address, sizeof address, "http://127.0.0.1:%d%s", port, path);
    snprintf(home, sizeof home, "{\"guest\":\"plugin:%s\"}", plugin);
    assert(web_open(slot, (const uint8_t *)address, strlen(address), (const uint8_t *)home, strlen(home)) && web_attach(1, slot, slot));
    corner[slot] = MACHINE_CORNER;
    act(slot, ACTION_FOCUS, "");
}
static void run(uint32_t slot, const char *script, const char *title) {
    act(slot, ACTION_RUN, script);
    assert(hears(slot, title));
}
static void stay_a_guest(int port) {
    visit_guest(8, port, "/", "one");
    assert(hears(8, "\"finished\":true") && strstr(said, "Came with: none"));
    assert(shows(8, 0x010203));
    // It leads nowhere by itself. What somebody clicks opens elsewhere, if the client wants that at all.
    run(8, "location = 'http://localhost:1/other'; setTimeout(() => document.title = 'still here', 400)", "\"title\":\"still here\"");
    assert(!strstr(said, "\"links\"") && !strstr(said, "\"error\""));
    run(8, "document.body.innerHTML = '<a style=\"position:fixed;inset:0\" href=\"https://example.test/out\">out</a>'; document.title = 'a link'", "\"title\":\"a link\"");
    click(8, GUEST_LEFT);
    assert(hears(8, "\"links\":[{\"url\":\"https://example.test/out\""));
    // The click can still say that it is finished.
    run(8, "location = '/again'", "/again\"");
    assert(hears_since(8, "/again\"", "\"finished\":true") && !strstr(said, "\"links\""));
    corner[8] = AGAIN_CORNER;
    run(8, "document.title = 'asked ' + confirm('Really?') + prompt('Name?')", "\"title\":\"asked falsenull\"");
    assert(!strstr(said, "\"dialog\""));
    run(8, "document.body.innerHTML = '<a download=a.txt href=\"data:text/plain,a\">a</a>'; document.querySelector('a').click(); setTimeout(() => document.title = 'no file', 400)",
        "\"title\":\"no file\"");
    assert(!strstr(said, "\"downloads\""));
    run(8, "document.body.innerHTML = '<input type=file style=\"position:fixed;inset:0;width:100%;height:100%\">'; document.querySelector('input').oncancel = () => document.title = 'no choice'; document.title = 'a file'",
        "\"title\":\"a file\"");
    click(8, GUEST_LEFT);
    assert(hears(8, "\"title\":\"no choice\"") && !strstr(said, "\"files\""));
    // Nobody can go back in it, or print it.
    run(8, "document.body.innerHTML = '<p style=\"font-size:200px\">words words words</p>'; document.title = 'words'", "\"title\":\"words\"");
    run(8, "getSelection().selectAllChildren(document.body); document.title = 'chosen'", "\"title\":\"chosen\"");
    click(8, GUEST_RIGHT);
    assert(hears(8, "\"menu\":{") && strstr(said, "\"label\":\"Copy\"") && !strstr(said, "\"label\":\"Back\"") && !strstr(said, "Reload"));
    visit_guest(9, port, "/", "two");
    assert(hears(9, "\"finished\":true") && strstr(said, "Came with: none"));
    visit_guest(10, port, "/", "one");
    assert(hears(10, "\"finished\":true") && strstr(said, "Came with: lasting=1; session=2"));
    // What a machine says instead of the page isn't one.
    visit_guest(11, port, "/gone", "one");
    assert(hears(11, "\"error\":401"));
}
// What a tool showed in a chat. The client's script is there first, and the client can wait for what the page says.
static void hear_an_app(int port) {
    static const char home[] = "{\"app\":true,\"script\":\"window.early = 'first'\"}";
    char address[64];
    snprintf(address, sizeof address, "http://127.0.0.1:%d/", port);
    assert(web_open(12, (const uint8_t *)address, strlen(address), (const uint8_t *)home, strlen(home)) && web_attach(1, 12, 12));
    assert(hears(12, "\"finished\":true"));
    act(12, ACTION_EVALUATE, "new Promise((done) => setTimeout(() => done(window.early + ' \\u00e9'), 100))");
    assert(hears(12, "\"evaluated\":{\"text\":\"first \xc3\xa9\"}"));
    act(12, ACTION_EVALUATE, "5");
    assert(hears(12, "\"evaluated\":{}"));
    act(12, ACTION_EVALUATE, "new Promise(() => {})");
    act(12, ACTION_RUN, "location.reload()");
    assert(hears(12, "\"evaluated\":{}"));
    act(12, ACTION_CLOSE, "");
    assert(hears(12, "\"closed\":true"));
}
// A chat drives a page over Chromium's protocol for developers, in a session of its own.
static char spoken[1 << 22];
static void speak(uint32_t slot, int action, const char *message) { web_action(slot, action, (const uint8_t *)message, strlen(message)); }
static const char *answers(uint32_t slot, const char *what) {
    size_t size = 0;
    for (const uint64_t until = now_ms() + PATIENCE_MS; now_ms() < until; listen_for(50)) {
        for (uint64_t next; (next = web_heard(slot, (uint8_t *)spoken, 0)); size = 0) {
            assert(size + next < sizeof spoken - 1 && web_heard(slot, (uint8_t *)spoken, sizeof spoken - 1) == next);
            spoken[next] = 0;
            if (strstr(spoken, what)) return spoken;
        }
    }
    fprintf(stderr, "nobody said %s, but at last: %.600s\n", what, spoken);
    assert(false);
    return NULL;
}
static void part_of(const char *from, const char *name, char out[static 64]) {
    const char *at = strstr(from, name);
    assert(at && sscanf(at + strlen(name), "%63[^\"]", out) == 1);
}
static void in_session(uint32_t slot, int action, const char *session, const char *rest) {
    char message[2048];
    assert(snprintf(message, sizeof message, "{%s,\"sessionId\":\"%s\"}", rest, session) < (int)sizeof message);
    speak(slot, action, message);
}
static void drive_a_page(void) {
    char target[64], session[64], message[256], guid[64], file[256];
    visit(1, "<body style='margin:0;height:100vh' onclick='document.title = [event.clientX, event.clientY, innerWidth].join()'>");
    speak(1, ACTION_SPEAK, "{\"id\":1000000001,\"method\":\"Target.getTargetInfo\",\"params\":{}}");
    part_of(answers(1, "\"id\":1000000001"), "\"targetId\":\"", target);
    snprintf(message, sizeof message, "{\"id\":1000000002,\"method\":\"Target.attachToTarget\",\"params\":{\"targetId\":\"%s\",\"flatten\":true}}", target);
    speak(1, ACTION_SPEAK, message);
    part_of(answers(1, "\"id\":1000000002"), "\"sessionId\":\"", session);

    // What it says is as large as it is, and the client's own questions go on beside it.
    in_session(1, ACTION_SPEAK, session, "\"id\":1000000003,\"method\":\"Runtime.evaluate\",\"params\":{\"expression\":\"'x'.repeat(1000000)\"}");
    assert(strlen(answers(1, "\"id\":1000000003")) > 1000000);
    act(1, ACTION_CHECK, "{\"id\":5,\"expression\":\"true\"}");
    assert(hears(1, "\"activity\":{\"id\":5,\"safe\":true"));
    in_session(1, ACTION_SPEAK, session, "\"id\":1000000004,\"method\":\"Runtime.enable\",\"params\":{}");
    in_session(1, ACTION_SPEAK, session, "\"id\":1000000005,\"method\":\"Runtime.evaluate\",\"params\":{\"expression\":\"console.log('to whoever listens')\"}");
    answers(1, "to whoever listens");

    // A device that is larger than its place shows smaller. Whoever drives it counts in points of the page.
    act(1, ACTION_DEVICE, "{\"id\":6,\"width\":1280,\"height\":960,\"ratio\":1,\"mobile\":false,\"touch\":false}");
    assert(hears(1, "\"resize\":{\"id\":6,\"ok\":true}"));
    forget(1);
    in_session(1, ACTION_POINT, session, "\"id\":1000000006,\"method\":\"Input.dispatchMouseEvent\",\"params\":{\"type\":\"mousePressed\",\"x\":1000,\"y\":700,\"button\":\"left\",\"clickCount\":1}");
    in_session(1, ACTION_POINT, session, "\"id\":1000000007,\"method\":\"Input.dispatchMouseEvent\",\"params\":{\"type\":\"mouseReleased\",\"x\":1000,\"y\":700,\"button\":\"left\",\"clickCount\":1}");
    answers(1, "\"id\":1000000007");
    assert(hears(1, "\"title\":\"1000,700,1280\""));
    in_session(1, ACTION_SPEAK, session, "\"id\":1000000008,\"method\":\"Page.captureScreenshot\",\"params\":{}");
    answers(1, "\"id\":1000000008,\"result\":{\"data\":\"iVBOR");
    act(1, ACTION_DEVICE, "{\"id\":7,\"width\":0,\"height\":0,\"ratio\":1,\"mobile\":false,\"touch\":false}");
    assert(hears(1, "\"resize\":{\"id\":7,\"ok\":true}"));

    // Chromium keeps a page awake that is driven, also when nobody sees it. Otherwise each move of the pointer takes 5 s.
    in_session(1, ACTION_SPEAK, session, "\"id\":1000000011,\"method\":\"Emulation.setFocusEmulationEnabled\",\"params\":{\"enabled\":true}");
    answers(1, "\"id\":1000000011");
    guests[1].calls->shows(guests[1].self, false);
    const uint64_t moved_at = now_ms();
    in_session(1, ACTION_POINT, session, "\"id\":1000000012,\"method\":\"Input.dispatchMouseEvent\",\"params\":{\"type\":\"mouseMoved\",\"x\":90,\"y\":60}");
    answers(1, "\"id\":1000000012");
    assert(now_ms() - moved_at < 4000);
    guests[1].calls->shows(guests[1].self, true);

    // Its machine may be another one, so it gets what the page downloads.
    in_session(1, ACTION_SPEAK, session, "\"id\":1000000009,\"method\":\"Runtime.evaluate\",\"params\":{\"expression\":\"Object.assign(document.createElement('a'), {download: 'said.txt', href: 'data:text/plain,hello'}).click()\"}");
    part_of(answers(1, "Browser.downloadWillBegin"), "\"guid\":\"", guid);
    // With a number when the folder has one from a run before.
    assert(strstr(spoken, "\"suggestedFilename\":\"said.txt\"") || strstr(spoken, "\"suggestedFilename\":\"said ("));
    snprintf(file, sizeof file, "\"guid\":\"%s\",\"data\":\"aGVsbG8=\"", guid);
    answers(1, file);
    answers(1, "\"state\":\"completed\"");
    snprintf(message, sizeof message, "{\"id\":1000000010,\"method\":\"Target.detachFromTarget\",\"params\":{\"sessionId\":\"%s\"}}", session);
    speak(1, ACTION_SPEAK, message);
    answers(1, "\"id\":1000000010");
}
static void drag_things(void) {
    visit(1, "<body ondragover='event.preventDefault()' ondrop='event.preventDefault(); const d = event.dataTransfer, n = d.files.length, f = d.files[0], all = [[...d.types].join(), "
             "d.getData(%22text/plain%22), d.getData(%22text/uri-list%22)]; if (!f) document.title = all.join(); "
             "else f.text().then(t => document.title = [n, f.name, t].join())'>");
    drop(1, &(GuestLoad){.text = (const uint8_t *)"words", .text_size = 5}, "\"title\":\"text/plain,words,\"");
    drop(1, &(GuestLoad){.link = (const uint8_t *)"https://one.test/", .link_size = 17}, "https://one.test/");
    char folder[] = "/tmp/page-test-XXXXXX", paths[128];
    assert(mkdtemp(folder));
    const int size = snprintf(paths, sizeof paths, "%s/Dropped ä.txt%c%s%c", folder, 0, folder, 0);
    FILE *f = fopen(paths, "we");
    assert(f && fputs("its text", f) >= 0 && fclose(f) == 0);
    drop(1, &(GuestLoad){.files = (const uint8_t *)paths, .files_size = (size_t)size}, "\"title\":\"2,Dropped ä.txt,its text\"");
    assert(remove(paths) == 0 && remove(folder) == 0);
    // One that leaves lands nowhere, and a page that wants nothing takes nothing.
    drag(1, GUEST_DRAG_COMES, GUEST_COPY, false, 9, &(GuestLoad){.text = (const uint8_t *)"no", .text_size = 2});
    assert(takes(GUEST_COPY));
    drag(1, GUEST_DRAG_LEAVES, GUEST_COPY, false, 9, NULL);

    // What a page lends itself comes back with what only it knows.
    visit(1, "<body style=margin:0><div draggable=true style='height:50vh;background:lime' ondragstart='event.dataTransfer.effectAllowed = %22move%22; "
             "event.dataTransfer.setData(%22one/own%22, %22its own%22)' ondragend='document.title += event.dataTransfer.dropEffect'></div><div style='height:50vh' "
             "ondragover='event.preventDefault()' ondrop='document.title = event.dataTransfer.getData(%22one/own%22)'></div>");
    lift(1);
    assert(loan.ways == GUEST_MOVE && loan.width && loan.height && !*loan.text);
    taken = 0;
    drag(1, GUEST_DRAG_COMES, GUEST_MOVE, true, HEIGHT - 20, NULL);
    assert(takes(GUEST_MOVE));
    drag(1, GUEST_DRAG_LANDS, GUEST_MOVE, true, HEIGHT - 20, NULL);
    guests[1].calls->lent(guests[1].self, GUEST_MOVE, WIDTH / 2.0f, HEIGHT - 20);
    assert(hears(1, "\"title\":\"its ownmove\""));

    // A picture is a file for others. Nobody takes it.
    visit(1, "<body style=margin:0><img alt=Sky style='width:100vw' src='data:image/png;base64,"
             "" DOT "'>");
    lift(1);
    assert(loan.ways & GUEST_COPY && loan.width && loan.bytes > 50 && strstr(loan.name, ".png"));
    guests[1].calls->lent(guests[1].self, 0, 0, 0);
}
// ---- Fingers

static void touch(uint32_t slot, GuestFingerAct act, uint32_t id, float x, float y) {
    const GuestFinger is = {.act = act, .id = id, .x = x, .y = y};
    guests[slot].calls->touches(guests[slot].self, &is);
}
static void touch_things(uint32_t slot) {
    const float x = WIDTH / 2.0f, y = HEIGHT / 2.0f;
    // A tap is a click that a page can tell from one of a mouse, and a page finds out that fingers reach it.
    visit(slot, "<body style='margin:0;height:100vh' onclick='document.title = event.pointerType + (%22ontouchstart%22 in window)'>");
    wait_for_page(slot);
    touch(slot, GUEST_FINGER_DOWN, 7, x, y);
    touch(slot, GUEST_FINGER_UP, 7, x, y);
    assert(hears(slot, "\"title\":\"touchtrue\""));
    // One that moves scrolls, and two that part zoom. Chromium says so only with the next picture of the page.
    visit(slot, "<body style='margin:0;height:5000px' onload='look = () => { document.title = visualViewport.scale > 1.2 ? %22zoomed%22 : scrollY > 200 ? %22scrolled%22 : %22%22; "
                "requestAnimationFrame(look) }; look()'>");
    wait_for_page(slot);
    touch(slot, GUEST_FINGER_DOWN, 1, x, y + 200);
    for (float by = 180; by >= -100; by -= 20) touch(slot, GUEST_FINGER_MOVES, 1, x, y + by);
    touch(slot, GUEST_FINGER_UP, 1, x, y - 100);
    assert(hears(slot, "\"title\":\"scrolled\""));
    touch(slot, GUEST_FINGER_DOWN, 2, x - 20, y);
    touch(slot, GUEST_FINGER_DOWN, 3, x + 20, y);
    for (float by = 30; by <= 200; by += 10) touch(slot, GUEST_FINGER_MOVES, 3, x + by, y);
    touch(slot, GUEST_FINGER_UP, 3, x + 200, y);
    touch(slot, GUEST_FINGER_UP, 2, x - 20, y);
    assert(hears(slot, "\"title\":\"zoomed\""));
    // A link opens its menu while the finger still rests on it.
    visit(slot, "<body style=margin:0><a style='display:block;height:100vh' href='https://example.test/'>A link</a>");
    wait_for_page(slot);
    touch(slot, GUEST_FINGER_DOWN, 4, x, y);
    assert(hears(slot, "\"menu\":{") && strstr(said, "Copy Link Address"));
    touch(slot, GUEST_FINGER_LOST, 4, x, y);
    // A word is selected, and has a small menu once the finger is gone.
    visit(slot, "<body style='margin:0;font:200px/480px sans-serif' oncontextmenu='document.title = %22rests%22'>word");
    wait_for_page(slot);
    touch(slot, GUEST_FINGER_DOWN, 5, 100, y);
    assert(hears(slot, "\"title\":\"rests\""));
    touch(slot, GUEST_FINGER_UP, 5, 100, y);
    assert(hears(slot, "\"menu\":{") && strstr(said, "\"label\":\"Copy\"") && !strstr(said, "\"label\":\"Cut\""));
    char choice[64];
    snprintf(choice, sizeof choice, "{\"id\":%d,\"command\":%d}", number_of("\"menu\":{\"id\":"), number_of("\"items\":[{\"id\":"));
    copied[0] = 0;
    act(slot, ACTION_CHOOSE, choice);
    for (const uint64_t until = now_ms() + PATIENCE_MS; strcmp(copied, "word") && now_ms() < until;) listen_for(20);
    assert(!strcmp(copied, "word"));
}
static int answer(char *out, size_t room, const char *format, int id, const char *with) { return snprintf(out, room, format, id, with); }

// In a dark app on a light desktop, no page turns light when the next one takes its place.
static void stay_dark(uint32_t slot) {
    visit(slot, AS_THE_APP);
    assert(shows(slot, 0x000000));
    const uint32_t before = corner[slot];
    go_to(slot, AS_THE_APP);
    for (const uint64_t until = now_ms() + PATIENCE_MS; color_at(slot, 1, 1) != corner[slot] && now_ms() < until; listen_for(1)) {
        GuestPicture p = {0};
        if (!guests[slot].calls->draws(guests[slot].self, true, &p)) continue;
        uint32_t first, last;
        memcpy(&first, p.pixels + p.row + 4, sizeof first);
        memcpy(&last, p.pixels + (size_t)(p.height - 1) * p.row, sizeof last);
        assert((first & 0xffffff) != before || (last & 0xffffff) == 0);
    }
    assert(shows(slot, 0x000000));
}

// ---- Paper

static bool is_asked_how(uint32_t slot, uint32_t times) {
    for (const uint64_t until = now_ms() + PATIENCE_MS; paper.times != times && now_ms() < until;) listen_for(20);
    return paper.times == times && paper.slot == slot;
}
static void print_as(const GuestPrint *how) { guests[paper.slot].calls->prints(guests[paper.slot].self, paper.number, how); }
// How many pages came, of this size in points.
static int pages_of(const char *title, const char *size) {
    const uint32_t before = sheets.times;
    for (const uint64_t until = now_ms() + PATIENCE_MS; sheets.times == before && now_ms() < until;) listen_for(20);
    assert(sheets.times == before + 1 && sheets.number == paper.number && !strcmp(sheets.title, title) && !memcmp(sheets.pdf, "%PDF", 4));
    int count = 0;
    for (const char *at = sheets.pdf; (at = memmem(at, (size_t)(sheets.pdf + sheets.size - at), "/MediaBox [0 0 ", 15)); count++) {
        at += 15;
        if (strncmp(at, size, strlen(size))) { fprintf(stderr, "a page has %.20s\n", at); return 0; }
    }
    return count;
}
static void print_things(void) {
    static const char five[] = "<title>Five pages</title><style>h1{break-after:page}</style><h1>One</h1><h1>Two</h1><h1>Three</h1><h1>Four</h1><h1 style=break-after:auto>Five</h1>";
    visit(1, five);
    act(1, ACTION_PRINT, "");
    assert(is_asked_how(1, 1) && !strcmp(paper.title, "Five pages") && !paper.has_selected && paper.usual.width > 200 && paper.usual.top == 10);
    print_as(&(GuestPrint){.what = GUEST_PRINTS_ALL, .paper = {.width = 210, .height = 297}});
    assert(pages_of("Five pages", "594.95996 841.9") == 5);
    // Nobody prints the same page twice at once.
    act(1, ACTION_PRINT, "");
    assert(is_asked_how(1, 2));
    act(1, ACTION_PRINT, "");
    print_as(&(GuestPrint){.what = GUEST_PRINTS_PAGES, .paper = {.width = 148, .height = 210, .is_across = 1}, .page_count = 2, .pages = {{1, 2}, {4, 4}}});
    assert(pages_of("Five pages", "594.95996 420") == 3 && paper.times == 2);
    visit(1, "<title>A part</title><p id=part>Selected</p><h1 style=break-before:page>Not</h1><script>getSelection().selectAllChildren(part)</script>");
    act(1, ACTION_PRINT, "");
    assert(is_asked_how(1, 3) && paper.has_selected);
    print_as(&(GuestPrint){.what = GUEST_PRINTS_SELECTED, .paper = {.width = 210, .height = 297}});
    assert(pages_of("A part", "594.95996 841.9") == 1);

    // A page that prints by itself waits for the person, who wants nothing after all.
    go_to(1, "<title>By itself</title><script>onload = () => setTimeout(() => { print(); document.title = 'goes on' })</script>");
    assert(is_asked_how(1, 4));
    print_as(&(GuestPrint){.what = GUEST_PRINTS_NOTHING});
    assert(hears(1, "\"title\":\"goes on\"") && sheets.times == 3);
    // Shops print a receipt like this: in a popup that is gone at once.
    act(1, ACTION_OFFER, "6");
    visit(1, "<body onclick='w = window.open(%22about:blank%22); w.document.write(%22<title>Receipt</title>Thanks%22); w.document.close(); w.print(); w.close()'>");
    click(1, GUEST_LEFT);
    assert(hears(1, "\"popup\":6"));
    for (int i = 0; i < 10; i++) listen_for(20);
    assert(web_open(6, NULL, 0, NULL, 0) && web_attach(1, 6, 6) && is_asked_how(6, 5));
    print_as(&(GuestPrint){.what = GUEST_PRINTS_ALL, .paper = {.width = 210, .height = 297}});
    assert(pages_of("Receipt", "594.95996 841.9") == 1 && hears(6, "\"closed\":true"));
}

int main(void) {
    signal(SIGPIPE, SIG_IGN);
    const uint64_t begun = now_ms();
    web_dark(1);
    assert(web_start());
    open_page(1, "data:text/html,<title>First %22page%22</title><body style='background:rgb(0,128,255)'>");
    assert(hears(1, "\"finished\":true") && strstr(said, "\"started\":true") && strstr(said, "First \\u0022page\\u0022"));
    assert(shows(1, 0x0080ff));
    printf("first page after %llu ms\n", (unsigned long long)(now_ms() - begun));
    uint32_t width, height, background;
    double scale;
    assert(web_live(1, &width, &height, &scale, &background) == 1 && width == WIDTH && height == HEIGHT && background == 0x0080ff);
    act(1, ACTION_SHOW, "");

    // One that can be light or dark is what the app is, and hears when that changes.
    visit(1, AS_THE_APP);
    assert(shows(1, 0x000000));
    web_dark(0);
    assert(shows(1, 0xffffff));

    // What it says about a place, which the client shows there. Half a letter isn't one.
    visit(1, "<body style='margin:0;height:100vh' title='One&%2310;&quot;two&quot;'>");
    rest(1);
    assert(hears(1, "\"hint\":\"One\\u000a\\u0022two\\u0022\""));
    visit(1, "<body style='margin:0;height:100vh' onload='document.body.title = %22x%22 + String.fromCodePoint(0x1f389).repeat(1000)'>");
    rest(1);
    assert(hears(1, "\"hint\":\"x\xf0\x9f\x8e\x89") && strstr(said, "\xf0\x9f\x8e\x89\""));
    click(1, GUEST_LEFT);
    assert(hears(1, "\"hint\":\"\""));

    visit(1, "<title>Second</title>find me, find me");
    assert(strstr(said, "\"back\":1"));
    act(1, ACTION_FIND, "find me");
    assert(hears(1, "\"matches\":2"));
    act(1, ACTION_BACK, "");
    assert(hears(1, "\"finished\":true") && hears(1, "\"forward\":1"));

    go_to(1, "<body onload='document.title = prompt(%22Name?%22, %22Ada%22)'>");
    assert(hears(1, "\"dialog\":{") && strstr(said, "\"message\":\"Name?\"") && strstr(said, "\"answer\":\"Ada\""));
    char reply[1024];
    answer(reply, sizeof reply, "{\"id\":%d,\"accept\":true,\"text\":\"%s\"}", number_of("\"dialog\":{\"id\":"), "Grace \\u00e9");
    act(1, ACTION_ANSWER, reply);
    assert(hears(1, "\"title\":\"Grace \xc3\xa9\""));

    // The pointer and the keys of the window, and what the page writes into the clipboard.
    visit(1, "<body style=margin:0><textarea style='width:100vw;height:100vh' oninput='document.title = this.value'></textarea>");
    click(1, GUEST_LEFT);
    act(1, ACTION_FOCUS, "");
    press(1, 38, 'a', 'a', 0);
    press(1, 56, 'b', 'b', 0);
    assert(hears(1, "\"title\":\"ab\"") && writes_as(GUEST_WRITES));
    guests[1].calls->types(guests[1].self, "한", strlen("한"));
    assert(hears(1, "\"title\":\"ab한\""));
    press(1, 38, 'a', 0, HELD_CONTROL);
    press(1, 54, 'c', 0, HELD_CONTROL);
    for (const uint64_t until = now_ms() + PATIENCE_MS; strcmp(copied, "ab한") && now_ms() < until;) listen_for(20);
    assert(!strcmp(copied, "ab한"));
    const GuestCopy other = {.text = (const uint8_t *)"from outside", .text_size = 12};
    guests[1].calls->finds(guests[1].self, &other);
    press(1, 55, 'v', 0, HELD_CONTROL);
    assert(hears(1, "\"title\":\"from outside\""));
    // Also while the computer is too busy to hand it over at once.
    const GuestCopy late = {.text = (const uint8_t *)" later", .text_size = 6};
    assert(signal_pages(getpid(), SIGSTOP) >= 2);
    guests[1].calls->finds(guests[1].self, &late);
    press(1, 55, 'v', 0, HELD_CONTROL);
    for (const uint64_t until = now_ms() + 2000; now_ms() < until;) listen_for(20);
    signal_pages(getpid(), SIGCONT);
    assert(hears(1, "\"title\":\"from outside later\""));
    // One that it has no use for comes back.
    press(1, 28, 't', 0, HELD_CONTROL);
    for (const uint64_t until = now_ms() + PATIENCE_MS; returned.code != 28 && now_ms() < until;) listen_for(20);
    assert(returned.code == 28 && returned.sym == 't' && returned.held == HELD_CONTROL);

    // The client shows the menu, and the choice goes back.
    guests[1].calls->types(guests[1].self, " and more", strlen(" and more"));
    press(1, 38, 'a', 0, HELD_CONTROL);
    click(1, GUEST_RIGHT);
    assert(hears(1, "\"menu\":{") && strstr(said, "\"label\":\"Copy\""));
    const char *copy = strstr(said, "\"label\":\"Copy\"");
    while (strncmp(copy, "{\"id\":", 6)) copy--;
    const int command = atoi(copy + 6);
    snprintf(reply, sizeof reply, "{\"id\":%d,\"command\":%d}", number_of("\"menu\":{\"id\":"), command);
    act(1, ACTION_CHOOSE, reply);
    for (const uint64_t until = now_ms() + PATIENCE_MS; strcmp(copied, "from outside later and more") && now_ms() < until;) listen_for(20);
    assert(!strcmp(copied, "from outside later and more"));

    choose_things();
    drag_things();
    select_things();
    suggest_things();

    // A popup keeps its opener, and waits for the client in the slot that it was offered.
    act(1, ACTION_OFFER, "2");
    visit(1, "<body onclick='w = window.open(%22about:blank%22); w.document.write(%22<title>Child</title><body style=background:lime><script>opener.document.title = 1 + 1</script>%22); w.document.close()'>");
    click(1, GUEST_LEFT);
    assert(hears(1, "\"title\":\"2\"") && hears(1, "\"popup\":2"));
    assert(web_open(2, NULL, 0, NULL, 0) && web_attach(1, 2, 2));
    assert(hears(2, "\"title\":\"Child\"") && shows(2, 0x00ff00));
    act(2, ACTION_CLOSE, "");
    assert(hears(2, "\"closed\":true"));

    // A page that only changes its address keeps its icon, which the client forgets with each start.
    visit(1, "<link rel=icon href='data:image/png;base64," DOT "'><body style='margin:0;height:100vh' onclick='history.pushState(null, %22%22)'>");
    assert(hears(1, "\"icon\":{\"w\":1"));
    click(1, GUEST_LEFT);
    assert(hears(1, "\"started\":true") && hears(1, "\"icon\":{\"w\":1"));

    touch_things(1);
    print_things();

    // The tools for developers are a page too, in the slot of the next popup.
    act(1, ACTION_OFFER, "5");
    visit(1, "<title>To inspect</title><style>:root{color-scheme:light dark;background:light-dark(white,black)}</style>");
    act(1, ACTION_TOOLS, "");
    assert(hears(1, "\"tools\":5"));
    assert(web_open(5, NULL, 0, NULL, 0) && web_attach(1, 5, 5));
    // They name the page that they are for once it has answered them.
    assert(hears(5, "\"title\":\"DevTools - "));
    // The page stays as dark as the app is, while they are there and after.
    web_dark(1);
    assert(shows(1, 0x000000));
    visit_dark(1);
    // Also when that changes again before they have answered, and no page that comes later hears of it.
    for (int32_t i = 0; i < 4; i++) web_dark(i % 2);
    for (int i = 0; i < 2; i++) {
        visit(1, "Words");
        // What is asked this way is answered after all that was said about the look.
        act(1, ACTION_CHECK, "{\"id\":1,\"inspected\":true,\"expression\":\"matchMedia('(prefers-color-scheme: dark)').matches\"}");
        assert(hears(1, "\"activity\":{\"id\":1,\"safe\":true,\"known\":true}"));
    }
    act(1, ACTION_TOOLS, "");
    assert(hears(5, "\"closed\":true"));
    visit_dark(1);
    web_dark(0);
    drive_a_page();

    const int port = begin_machine();
    write_after_search(1, port);
    leave_loading(1, port);
    open_document(5, port);

    stay_a_guest(port);
    hear_an_app(port);

    // The first page of a machine waits until the way there is ready. What the window tells it meanwhile isn't lost.
    visit_machine(3, port, "Came with: none");
    // As in the window, which gives a page no keys before it shows something.
    assert(shows(3, 0x010203));
    press(3, 38, 'a', 'a', 0);
    assert(hears(3, "\"title\":\"a\""));
    web_dark(1);
    assert(shows(3, 0x000000));
    visit_dark(3);
    visit_machine(4, port, "Came with: lasting=1; session=2");

    // A page that crashes says so, and can be loaded again. So can all when the whole browser ends by itself.
    act(1, ACTION_VISIT, "chrome://crash");
    assert(hears(1, "\"error\":-1000"));
    visit_dark(1);
    end_browser(SIGKILL);
    assert(hears(1, "\"error\":-1000"));
    act(1, ACTION_VISIT, "data:text/html,<title>A new browser</title><body style='background:rgb(9,8,7)'>");
    assert(hears(1, "\"finished\":true") && hears(1, "A new browser") && shows(1, 0x090807));
    visit_dark(1);
    stay_dark(1);

    const uint64_t ending = now_ms();
    web_stop();
    printf("ended after %llu ms\n", (unsigned long long)(now_ms() - ending));
    // The client waits 2 s at most, however busy the computer is.
    assert(now_ms() - ending < 3000);
    // The rest of it goes by itself, and takes its profile along.
    while (wait(NULL) > 0) {}
    stay_signed_in(port);
    puts("the browser works");
}
