// An app that lives without a window: it hears of quitting, of the Dock and of a second copy, its item in the menu bar
// has a menu, and a window opens and closes beside it. A second process sends and claims, so nothing else is disturbed.
#include "harness.h"
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;
NSMenu *ui_shell_test_item(void);

static uint64_t g_app;

static uint64_t claim(const char *file, uint64_t wait_ms) {
    return blood_ui_app_claim((const uint8_t *)file, strlen(file), NULL, 0, wait_ms);
}

// Waits for an event of `kind` in the app's own inbox. By the clock, because this Mac may be busy.
static HostEvent wait_for(uint32_t kind) {
    HostEvent some[64];
    NSDate *late = [NSDate dateWithTimeIntervalSinceNow:30.0];
    while (late.timeIntervalSinceNow > 0.0) {
        uint64_t n = blood_ui_poll(g_app, 20u, some, 64u);
        for (uint64_t i = 0u; i < n; i++) if (some[i].kind == kind) return some[i];
    }
    CHECK(false, "no event of kind %u", kind);
    return some[0];
}

// Changes to the item wait until no menu is open.
static void let_it_settle(void) {
    HostEvent some[64];
    for (int i = 0; i < 3; i++) (void)blood_ui_poll(g_app, 5u, some, 64u);
}

// The item with its menu as Blood writes them, in hexadecimal: "Open" and "Quit".
static void test_item(const char *hex) {
    uint8_t wire[1024];
    size_t len = strlen(hex) / 2u;
    CHECK(len > 0u && len < sizeof wire);
    for (size_t i = 0u; i < len; i++) CHECK(sscanf(hex + 2u * i, "%2hhx", &wire[i]) == 1);
    CHECK(blood_ui_app_set_item(g_app, 7u, wire, len) == 1u);
    let_it_settle();
    NSMenu *menu = ui_shell_test_item();
    CHECK(menu.numberOfItems == 2 && [[menu itemAtIndex:1].title isEqualToString:@"Quit"]);
    [menu performActionForItemAtIndex:1];
    HostEvent got = wait_for(UI_INBOX_EV_MENU);
    CHECK(got.mods == UI_ANSWER_ITEM && got.a == 2 && got.b == 7, "%u %d %d", got.mods, got.a, got.b);
    CHECK(blood_ui_app_set_item(g_app, 0u, wire, 0u) == 1u);
    let_it_settle();
    CHECK(!ui_shell_test_item());
}

static bool click_in_dock(void) {
    return [NSApp.delegate applicationShouldHandleReopen:NSApp hasVisibleWindows:NO];
}

// The app: it says hello, then answers what the other process does to it.
static int app(const char *file, const char *item) {
    setenv("MISO_BACKGROUND", "1", 1);
    CHECK(claim(file, 0u) == UI_CLAIM_ALONE);
    g_app = blood_ui_app_open(UI_APP_OUTSIDE_DOCK);
    CHECK(g_app != 0u && blood_ui_app_open(0u) == g_app);
    CHECK(NSApp.windows.count == 0u && NSApp.activationPolicy != NSApplicationActivationPolicyRegular);
    CHECK(blood_ui_app_show_in_dock(g_app, 1u) == 1u && blood_ui_app_show_in_dock(g_app, 2u) == 0u);
    test_item(item);

    CHECK(!click_in_dock(), "macOS would open a window of its own");
    CHECK(wait_for(UI_EV_REOPEN).a == 0);
    g_host = open_window();
    CHECK(blood_ui_set_visible(g_host, 1u) == 1u);
    CHECK(click_in_dock(), "macOS brings a window back that is minimized");
    CHECK(wait_for(UI_EV_REOPEN).a == 1);
    [NSNotificationCenter.defaultCenter postNotificationName:NSApplicationDidBecomeActiveNotification object:NSApp];
    CHECK(wait_for(UI_EV_ACTIVE).a == 1);
    blood_ui_close(g_host);

    puts("ready");
    fflush(stdout);
    // The second copy.
    CHECK(wait_for(UI_EV_REOPEN).a == 0);
    puts("reopened");
    fflush(stdout);
    HostEvent quit = wait_for(UI_INBOX_EV_QUIT);
    CHECK(quit.mods == UI_QUIT_APP && blood_ui_refuse_quit() == 1u);
    quit = wait_for(UI_INBOX_EV_QUIT);
    CHECK(quit.mods == UI_QUIT_APP);
    // Whoever asked gets the answer with this, although no window ever closes.
    blood_ui_close(g_app);
    return 7;
}

static NSAppleEventDescriptor *ask_to_quit(pid_t pid, NSError **why) {
    NSAppleEventDescriptor *quit = [NSAppleEventDescriptor
        appleEventWithEventClass:kCoreEventClass eventID:kAEQuitApplication
                targetDescriptor:[NSAppleEventDescriptor descriptorWithProcessIdentifier:pid]
                        returnID:kAutoGenerateReturnID transactionID:kAnyTransactionID];
    return [quit sendEventWithOptions:NSAppleEventSendWaitForReply timeout:30.0 error:why];
}

static void hear_line(FILE *from, const char *line) {
    char got[64] = { 0 };
    CHECK(fgets(got, sizeof got, from) && strncmp(got, line, strlen(line)) == 0, "%s", got);
}

int main(int argc, char **argv) {
    @autoreleasepool {
        CHECK(argc > 1);
        if (argc > 2) return app(argv[2], argv[1]);
        // The next claim makes the file, as at the first start.
        char file[] = "/tmp/ui_claim.XXXXXX";
        CHECK(close(mkstemp(file)) == 0 && unlink(file) == 0);
        int out[2];
        CHECK(pipe(out) == 0);
        posix_spawn_file_actions_t actions;
        posix_spawn_file_actions_init(&actions);
        posix_spawn_file_actions_adddup2(&actions, out[1], 1);
        pid_t pid = 0;
        CHECK(posix_spawn(&pid, argv[0], &actions, NULL, (char *[]){ argv[0], argv[1], file, NULL }, environ) == 0);
        close(out[1]);
        FILE *said = fdopen(out[0], "r");
        hear_line(said, "ready");

        setenv("MISO_BACKGROUND", "1", 1);
        CHECK(claim(file, 100u) == UI_CLAIM_TAKEN);
        hear_line(said, "reopened");
        NSError *error = nil;
        NSAppleEventDescriptor *no = ask_to_quit(pid, &error);
        CHECK([no paramDescriptorForKeyword:keyErrorNumber].int32Value == userCanceledErr || error.code == userCanceledErr,
              "%s", error.description.UTF8String);
        error = nil;
        NSAppleEventDescriptor *yes = ask_to_quit(pid, &error);
        CHECK(yes && !error, "%s", error.description.UTF8String);
        int status = 0;
        CHECK(waitpid(pid, &status, 0) == pid);
        CHECK(WIFEXITED(status) && WEXITSTATUS(status) == 7, "%d", status);

        // The file is free once its process is gone. One that belongs to somebody else in any way is never taken.
        CHECK(claim(file, 0u) == UI_CLAIM_ALONE);
        CHECK(unlink(file) == 0 && symlink("/tmp/ui_claim_elsewhere", file) == 0);
        CHECK(claim(file, 0u) == 0u && unlink(file) == 0);
        CHECK(claim("/nowhere/file", 0u) == 0u && claim("", 0u) == 0u);
        puts("ok");
    }
    return 0;
}
