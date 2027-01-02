// Starting other apps for the person: with a browser that is a script, and a file manager that is this program. Run it
// with test.sh. It needs no screen: its window is on a Desktop that only gives tokens.
#define _GNU_SOURCE
#include "bus.h"
#include "desktop.h"
#include "../mac/host_numbers_mac.h"
#include <assert.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define FILES "org.freedesktop.FileManager1"
// Writes down what it got, and then does what the address says.
#define BROWSER "#!/bin/sh\nprintf '%s|%s|%s' \"$1\" \"$XDG_ACTIVATION_TOKEN\" \"$DESKTOP_STARTUP_ID\" > \"$HOME/opened\"\ncase $1 in *stays*) exec sleep 4 ;; *fails*) exit 4 ;; esac\n"

uint64_t blood_linux_open_outside(const uint8_t *what, uint64_t len);
uint64_t blood_linux_show_outside(const uint8_t *path, uint64_t len);

static enum { GIVES_A_TOKEN, SAYS_NOTHING } system_;
static void lets_start(Window *w) { (void)w; if (system_ == GIVES_A_TOKEN) outside_token("token-of-the-click"); }
static void nothing(Window *w) { (void)w; }
static const Desktop notes = { .close = nothing, .lets_start = lets_start };

typedef struct { uint64_t (*call)(const uint8_t *, uint64_t); const char *what; uint64_t answer; atomic_bool done; } Job;
static void *work(void *context) {
    Job *const j = context;
    j->answer = j->call((const uint8_t *)j->what, strlen(j->what));
    atomic_store(&j->done, true);
    return NULL;
}
// On a worker, while this thread goes on as the one that polls.
static uint64_t on_worker(uint64_t (*call)(const uint8_t *, uint64_t), const char *what) {
    Job j = { .call = call, .what = what };
    pthread_t thread;
    assert(pthread_create(&thread, NULL, work, &j) == 0);
    while (!atomic_load(&j.done)) { outside_serve(); (void)usleep(1000); }
    assert(pthread_join(thread, NULL) == 0);
    return j.answer;
}
static bool opened(const char *expected) {
    char file[512], text[512] = "";
    (void)snprintf(file, sizeof file, "%s/opened", getenv("HOME"));
    FILE *f = fopen(file, "r");
    if (!f) return !expected;
    (void)fread(text, 1u, sizeof text - 1u, f);
    (void)fclose(f);
    (void)unlink(file);
    if (expected && strcmp(text, expected)) (void)fprintf(stderr, "opened %s\n", text);
    return expected && !strcmp(text, expected);
}
static void test_open(void) {
    assert(on_worker(blood_linux_open_outside, "https://a.example/b?c=1&d=%20e") == 1u);
    assert(opened("https://a.example/b?c=1&d=%20e|token-of-the-click|token-of-the-click"));
    assert(!on_worker(blood_linux_open_outside, "https://fails.example") && opened("https://fails.example|token-of-the-click|token-of-the-click"));
    assert(!on_worker(blood_linux_open_outside, "--help") && !on_worker(blood_linux_open_outside, "") && opened(NULL));
    // The browser itself, which ends when the person closes it. The next page doesn't wait for that.
    const uint64_t begun = blood_ui_probe_clock();
    assert(on_worker(blood_linux_open_outside, "https://stays.example") == 1u && opened("https://stays.example|token-of-the-click|token-of-the-click"));
    assert(on_worker(blood_linux_open_outside, "https://a.example") == 1u && blood_ui_probe_clock() - begun < 3500000000uLL);
    // Without a token, and without the one that started this program.
    assert(opened("https://a.example|token-of-the-click|token-of-the-click") && setenv("XDG_ACTIVATION_TOKEN", "old", 1) == 0);
    system_ = SAYS_NOTHING;
    assert(on_worker(blood_linux_open_outside, "https://a.example") == 1u && opened("https://a.example||"));
    system_ = GIVES_A_TOKEN;
}

static char shown[512];
static DBusHandlerResult file_manager(DBusConnection *bus, DBusMessage *call, void *context) {
    (void)context;
    if (!dbus_message_is_method_call(call, FILES, "ShowItems")) return DBUS_HANDLER_RESULT_NOT_YET_HANDLED;
    char **all = NULL;
    int count = 0;
    const char *token = NULL;
    assert(dbus_message_get_args(call, NULL, DBUS_TYPE_ARRAY, DBUS_TYPE_STRING, &all, &count, DBUS_TYPE_STRING, &token, DBUS_TYPE_INVALID) && count == 1);
    (void)snprintf(shown, sizeof shown, "%s|%s", all[0], token);
    dbus_free_string_array(all);
    DBusMessage *const answer = dbus_message_new_method_return(call);
    (void)dbus_connection_send(bus, answer, NULL);
    dbus_message_unref(answer);
    return DBUS_HANDLER_RESULT_HANDLED;
}
static void *serve(void *context) {
    while (dbus_connection_read_write_dispatch(context, -1)) {}
    return NULL;
}
static void test_show(void) {
    char file[512], expected[600];
    (void)snprintf(file, sizeof file, "%s/a b.txt", getenv("HOME"));
    FILE *f = fopen(file, "w");
    assert(f && fclose(f) == 0);
    assert(!on_worker(blood_linux_show_outside, "/nowhere/a.txt") && !on_worker(blood_linux_show_outside, "a.txt"));
    DBusConnection *const bus = dbus_bus_get_private(DBUS_BUS_SESSION, NULL);
    assert(bus && dbus_connection_add_filter(bus, file_manager, NULL, NULL));
    dbus_connection_set_exit_on_disconnect(bus, FALSE);
    assert(dbus_bus_request_name(bus, FILES, 0u, NULL) == DBUS_REQUEST_NAME_REPLY_PRIMARY_OWNER);
    pthread_t thread;
    assert(pthread_create(&thread, NULL, serve, bus) == 0);
    (void)snprintf(expected, sizeof expected, "file://%s/a%%20b.txt|token-of-the-click", getenv("HOME"));
    assert(on_worker(blood_linux_show_outside, file) == 1u && !strcmp(shown, expected) && opened(NULL));
}

int main(void) {
    char folder[512], script[600], path[2048];
    (void)dbus_threads_init_default();
    (void)snprintf(folder, sizeof folder, "%s/bin", getenv("HOME"));
    (void)snprintf(script, sizeof script, "%s/xdg-open", folder);
    (void)snprintf(path, sizeof path, "%s:/usr/bin:/bin", folder);
    assert(mkdir(folder, 0700) == 0);
    FILE *f = fopen(script, "w");
    assert(f && fputs(BROWSER, f) >= 0 && fclose(f) == 0 && chmod(script, 0700) == 0 && setenv("PATH", path, 1) == 0);
    const uint64_t host = blood_ui_open(300u, 200u, (const uint8_t *)"Test", 4u, UI_WINDOW_HEADLESS_DAEMON);
    assert(host);
    { BORROW(w, host); w->desktop = &notes; }
    test_open();
    test_show();
    { BORROW(w, host); w->desktop = NULL; }
    (void)blood_ui_close(host);
    (void)puts("outside: ok");
    return 0;
}
