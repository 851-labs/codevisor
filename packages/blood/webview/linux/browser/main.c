// The browser of the client on Linux. The same program is every process of Chromium. The first one talks with the client
// over the socket of ../../protocol.h, and ends with it.
#include "linux.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <ftw.h>
#include <langinfo.h>
#include <locale.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#include "include/cef_api_hash.h"

enum { PATH_ROOM = 4096, MOST_ORDER = 1 << 26, MOST_TRIES = 5, RETRY_MS = 100, MOST_OPEN = 16 };
// A browser ends within seconds. Beside builds that use every core it can take up to half a minute, and who doesn't wait
// for it is signed out of every page until the next start.
enum { LONGEST_HAND_OVER_MS = 60000 };
#define PROFILES "browser-"

bool is_trial;
char profile[PATH_ROOM];
static int client_socket = -1;

// ---- The client

static pthread_mutex_t speaking = PTHREAD_MUTEX_INITIALIZER;
static void send_all(const void *bytes, size_t size) {
    for (ssize_t done; size; size -= (size_t)done, bytes = (const uint8_t *)bytes + done) {
        done = send(client_socket, bytes, size, MSG_NOSIGNAL);
        if (done < 0 && errno == EINTR) done = 0;
        else if (done < 0) return;
    }
}
void say(uint32_t slot, int32_t kind, const void *head, size_t head_size, const void *bytes, size_t size) {
    const Head about = {slot, kind, (uint32_t)(head_size + size)};
    pthread_mutex_lock(&speaking);
    send_all(&about, sizeof about);
    send_all(head, head_size);
    send_all(bytes, size);
    pthread_mutex_unlock(&speaking);
}
void say_file(uint32_t slot, int32_t kind, const void *head, size_t size, int file) {
    Head about = {slot, kind, (uint32_t)size};
    union { struct cmsghdr head; char room[CMSG_SPACE(sizeof(int))]; } control = {0};
    struct iovec part = {&about, sizeof about};
    struct msghdr message = {.msg_iov = &part, .msg_iovlen = 1, .msg_control = &control, .msg_controllen = sizeof control};
    struct cmsghdr *with = CMSG_FIRSTHDR(&message);
    with->cmsg_level = SOL_SOCKET;
    with->cmsg_type = SCM_RIGHTS;
    with->cmsg_len = CMSG_LEN(sizeof file);
    memcpy(CMSG_DATA(with), &file, sizeof file);
    pthread_mutex_lock(&speaking);
    ssize_t done;
    while ((done = sendmsg(client_socket, &message, MSG_NOSIGNAL)) < 0 && errno == EINTR) {}
    if (done >= 0) {
        send_all((const uint8_t *)&about + done, sizeof about - (size_t)done);
        send_all(head, size);
    }
    pthread_mutex_unlock(&speaking);
}
static bool read_all(void *out, size_t size) {
    for (ssize_t done; size; size -= (size_t)done, out = (uint8_t *)out + done) {
        done = recv(client_socket, out, size, 0);
        if (done < 0 && errno == EINTR) done = 0;
        else if (done <= 0) return false;
    }
    return true;
}
static void *hear(void *unused) {
    (void)unused;
    Head about;
    while (read_all(&about, sizeof about) && about.size <= MOST_ORDER) {
        uint8_t *bytes = malloc(about.size ? about.size : 1);
        if (!bytes || !read_all(bytes, about.size)) { free(bytes); break; }
        take_order(about, bytes);
    }
    client_gone();
    return NULL;
}

void obey_here(Page *page, int32_t kind, const uint8_t *bytes, size_t size) {
    GuestPointer to;
    GuestFinger finger;
    GuestKey key;
    // What is pasted has to be there first.
    if (kind >= ASK_POINTER && kind <= ASK_KEYBOARD && wait_for_clipboard(page->slot, kind, bytes, size)) return;
    cef_browser_host_t *host = page->browser->get_host(page->browser);
    switch (kind) {
    case ACTION_CAPTURE: take_picture(page); break;
    case ACTION_CHOOSE: choose(page, bytes, size); break;
    case ACTION_GIVE_FILES: choose_files(page, bytes, size); break;
    // Chromium would ask again as soon as the first answer is there.
    case ACTION_TAKE_ROW: take_row(page, bytes, size); break;
    case ACTION_PRINT: if (!asks_print(page)) host->print(host); break;
    case ASK_POINTER:
        if (size == sizeof to) point(page, memcpy(&to, bytes, sizeof to));
        break;
    case ASK_TOUCH:
        if (size == sizeof finger) touch(page, memcpy(&finger, bytes, sizeof finger));
        break;
    case ASK_KEY:
        if (size == sizeof key) press(page, memcpy(&key, bytes, sizeof key));
        break;
    case ASK_MARK: mark_text(page, bytes, size); break;
    case ASK_TYPE: type_text(page, bytes, size); break;
    case ASK_KEYBOARD: key_page(page, size && *bytes); break;
    case ASK_CLIPBOARD: give_clipboard(bytes, size); break;
    case ASK_DRAG: drag(page, bytes, size); break;
    case ASK_LENT: lent(bytes, size); break;
    case ASK_PASTE: paste_selected(page, bytes, size); break;
    case ASK_PRINT: print_as(page, bytes, size); break;
    case ASK_SEEN: see_page(page, size && *bytes); break;
    default: break;
    }
    RELEASE(host);
}

// ---- Files

const char path_separator = '/';
bool make_folder(const char *path) { return mkdir(path, 0700) == 0 || errno == EEXIST; }
bool is_there(const char *path) {
    struct stat is;
    return lstat(path, &is) == 0 || errno != ENOENT;
}
FILE *open_to_read(const char *path) { return fopen(path, "rbe"); }
// As the desktop says it: a line such as XDG_DOWNLOAD_DIR="$HOME/Downloads".
static bool named_downloads(const char *home, char out[static PATH_ROOM]) {
    static const char name[] = "XDG_DOWNLOAD_DIR=\"";
    const char *config = getenv("XDG_CONFIG_HOME");
    char path[PATH_ROOM], line[PATH_ROOM];
    const int size = config && *config == '/' ? snprintf(path, sizeof path, "%s/user-dirs.dirs", config) : snprintf(path, sizeof path, "%s/.config/user-dirs.dirs", home);
    FILE *f = size < (int)sizeof path ? fopen(path, "re") : NULL;
    bool is_found = false;
    while (f && fgets(line, sizeof line, f)) {
        const char *at = line + strspn(line, " \t");
        char *end = strrchr(line, '"');
        if (strncmp(at, name, sizeof name - 1) || !end || end < at + sizeof name - 1) continue;
        *end = 0;
        at += sizeof name - 1;
        const bool is_in_home = !strncmp(at, "$HOME/", 6);
        if (is_in_home || *at == '/') is_found = snprintf(out, PATH_ROOM, "%s%s", is_in_home ? home : "", is_in_home ? at + 5 : at) < PATH_ROOM;
    }
    if (f) fclose(f);
    return is_found;
}
char *downloads_folder(void) {
    const char *home = getenv("HOME");
    char path[PATH_ROOM];
    if (!home || *home != '/') return copy_of("");
    if (!named_downloads(home, path) && snprintf(path, sizeof path, "%s/Downloads", home) >= (int)sizeof path) return copy_of("");
    return copy_of(make_folder(path) ? path : home);
}
void open_file(const char *path) { say(0, SAY_OPEN_FILE, NULL, 0, path, strlen(path)); }
void show_file(const char *path) { say(0, SAY_SHOW_FILE, NULL, 0, path, strlen(path)); }

// ---- The profile: one that stays, or one that goes with the program

static int delete_one(const char *path, const struct stat *is, int kind, struct FTW *where) {
    (void)is;
    (void)kind;
    (void)where;
    (void)remove(path);
    return 0;
}
static void delete_folder(const char *path) { (void)nftw(path, delete_one, MOST_OPEN, FTW_DEPTH | FTW_PHYS | FTW_MOUNT); }
static int hold(const char *folder, int how, int longest_ms) {
    char path[PATH_ROOM + 16];
    snprintf(path, sizeof path, "%s/in-use", folder);
    const int file = open(path, how | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (file < 0) return -1;
    for (int waited = 0; flock(file, LOCK_EX | LOCK_NB); waited += RETRY_MS) {
        if (errno != EWOULDBLOCK || waited >= longest_ms) { close(file); return -1; }
        usleep(RETRY_MS * 1000);
    }
    return file;
}
// A browser that couldn't tidy up left its folder behind. Nobody holds the file in it any more.
static void delete_old(const char *in) {
    DIR *folder = opendir(in);
    for (struct dirent *one; folder && (one = readdir(folder));) {
        char path[PATH_ROOM];
        if (strncmp(one->d_name, PROFILES, sizeof PROFILES - 1) || snprintf(path, sizeof path, "%s/%s", in, one->d_name) >= (int)sizeof path) continue;
        const int file = hold(path, 0, 0);
        if (file < 0) continue;
        delete_folder(path);
        close(file);
    }
    if (folder) closedir(folder);
}
// In the person's folder for such things, since many systems have /tmp in their memory.
static int make_profile(void) {
    const char *caches = getenv("XDG_CACHE_HOME"), *home = getenv("HOME");
    const bool is_named = caches && *caches == '/', has_home = home && *home == '/';
    char in[PATH_ROOM];
    const int size = is_named ? snprintf(in, sizeof in, "%s", caches) : has_home ? snprintf(in, sizeof in, "%s/.cache", home) : snprintf(in, sizeof in, "/tmp");
    if (size < 0 || size + 64 > PATH_ROOM || !make_folder(in)) return -1;
    strcat(in, "/dev.codevisor.Codevisor");
    if (!make_folder(in)) return -1;
    delete_old(in);
    if (snprintf(profile, sizeof profile, "%s/" PROFILES "XXXXXX", in) >= (int)sizeof profile || !mkdtemp(profile)) return -1;
    const int held = hold(profile, O_CREAT, 0);
    return held >= 0 && snprintf(cache, PATH_ROOM, "%s/Chromium-v2", profile) < PATH_ROOM && make_folder(cache) ? held : -1;
}
static int keep_profile(const char *folder) {
    if (snprintf(cache, PATH_ROOM, "%s/Chromium-v2", folder) >= PATH_ROOM || !make_folder(folder) || !make_folder(cache)) return -1;
    strcpy(profile, folder);
    // The browser of the run before can still have it.
    const int held = hold(profile, O_CREAT, LONGEST_HAND_OVER_MS);
    if (held < 0) return -1;
    // One that couldn't end well left its marks. If this computer has another name since then, Chromium would believe
    // that another one uses the profile.
    static const char *const old[] = {"Chromium-v2/SingletonLock", "Chromium-v2/SingletonCookie", "Chromium-v2/SingletonSocket", "chromium.log"};
    for (size_t i = 0; i < sizeof old / sizeof *old; i++) {
        char path[PATH_ROOM + 64];
        snprintf(path, sizeof path, "%s/%s", profile, old[i]);
        (void)unlink(path);
    }
    return held;
}

// ---- The sandbox

static bool is_helper(const char *path) {
    struct stat is;
    return path && *path && stat(path, &is) == 0 && S_ISREG(is.st_mode) && is.st_uid == 0 && is.st_mode & S_ISUID && access(path, X_OK) == 0;
}
// Chromium has two ways. A helper that belongs to root, which our package brings, or namespaces that anybody may make.
// Some systems allow those, but nothing in them.
static bool has_namespaces(void) {
    const pid_t child = fork();
    if (!child) _exit(unshare(CLONE_NEWUSER) || unshare(CLONE_NEWPID | CLONE_NEWNET));
    int status = -1;
    while (child > 0 && waitpid(child, &status, 0) < 0 && errno == EINTR) {}
    return child > 0 && WIFEXITED(status) && !WEXITSTATUS(status);
}
static bool has_sandbox(void) {
    static const char name[] = "chrome-sandbox";
    char path[PATH_ROOM];
    const ssize_t size = readlink("/proc/self/exe", path, sizeof path - sizeof name);
    if (size <= 0) return false;
    path[size] = 0;
    strcpy(strrchr(path, '/') + 1, name);
    if (is_helper(path)) return true;
    // A version that the app fetched itself has none that belongs to root, but the package under it does. Chromium takes
    // one from elsewhere only if its own program belongs to the person.
    struct stat program;
    const bool is_own = stat("/proc/self/exe", &program) == 0 && program.st_uid == getuid();
    if (is_own && is_helper(getenv("CHROME_DEVEL_SANDBOX"))) return true;
    if (is_own && is_helper(PACKAGE_HELPER)) return setenv("CHROME_DEVEL_SANDBOX", PACKAGE_HELPER, 1) == 0;
    return has_namespaces();
}

// ---- Running

static cef_display_handler_t *CEF_CALLBACK get_display(cef_client_t *self) { (void)self; return &display; }
static cef_render_handler_t *CEF_CALLBACK get_rendering(cef_client_t *self) { (void)self; return &rendering; }
static cef_context_menu_handler_t *CEF_CALLBACK get_menus(cef_client_t *self) { (void)self; return &menus; }
static cef_dialog_handler_t *CEF_CALLBACK get_choosers(cef_client_t *self) { (void)self; return &choosers; }
static cef_print_handler_t *CEF_CALLBACK get_printing(cef_client_t *self) { (void)self; return &printing; }
static cef_frame_handler_t *CEF_CALLBACK get_frames(cef_client_t *self) { (void)self; return &frames; }
static cef_render_process_handler_t *CEF_CALLBACK get_in_page(cef_app_t *self) { (void)self; return &in_page; }
static cef_app_t app = {.base = BASE(cef_app_t), .get_render_process_handler = get_in_page};

static const char *switch_of(int count, char **words, const char *name) {
    for (int i = 1; i < count; i++) if (!strncmp(words[i], name, strlen(name))) return words[i] + strlen(name);
    return NULL;
}
// The system ends everything at once when somebody logs out. The same happens then as when the client ends: hear() has
// nothing more to read. The client hears nothing more either, or it would take its pages for closed and forget the tabs.
static void end_well(int signal) {
    (void)signal;
    shutdown(client_socket, SHUT_RDWR);
}
void end_within(int ms) { alarm((unsigned)(ms + 999) / 1000); }
static int run(const cef_main_args_t *args) {
    const char *number = switch_of(args->argc, args->argv, SOCKET_SWITCH);
    is_trial = switch_of(args->argc, args->argv, TRIAL_SWITCH) != NULL;
    client_socket = number ? atoi(number) : -1;
    // The other processes of Chromium must not hold it, or the client would never notice an end.
    if (client_socket < 3 || fcntl(client_socket, F_SETFD, FD_CLOEXEC)) return 1;
    const char *without = getenv(NO_SANDBOX_VARIABLE);
    const bool is_open = without && !strcmp(without, "1");
    if (!is_open && !has_sandbox()) return EXIT_NO_SANDBOX;
    const char *folder = switch_of(args->argc, args->argv, PROFILE_SWITCH);
    int in_use = folder ? keep_profile(folder) : -1;
    const bool stays = in_use >= 0;
    // Pages work without it too, only without the sign-ins.
    if (!stays) in_use = make_profile();
    if (in_use < 0) return 1;
    display.on_cursor_change = cursor_changed;
    display.on_tooltip = hint_changed;
    client.get_frame_handler = get_frames;
    client.get_display_handler = get_display;
    client.get_render_handler = get_rendering;
    client.get_context_menu_handler = get_menus;
    client.get_dialog_handler = get_choosers;
    client.get_print_handler = get_printing;
    client.on_process_message_received = page_answered;
    cef_settings_t settings = {.size = sizeof settings, .log_severity = LOGSEVERITY_WARNING, .windowless_rendering_enabled = 1, .no_sandbox = is_open};
    char log[PATH_ROOM + 16];
    snprintf(log, sizeof log, "%s/chromium.log", profile);
    settings.root_cache_path = string_of(cache, strlen(cache));
    settings.log_file = string_of(log, strlen(log));
    // It says everything twice, and the log has it.
    const int nowhere = is_trial ? -1 : open("/dev/null", O_WRONLY | O_CLOEXEC);
    if (nowhere >= 0) dup2(nowhere, STDERR_FILENO);
    const bool is_started = cef_initialize(args, &settings, &app, NULL);
    cef_string_clear(&settings.root_cache_path);
    cef_string_clear(&settings.log_file);
    // Chromium has its own way, which doesn't wait for anything to be written.
    const struct sigaction ending = {.sa_handler = end_well, .sa_flags = SA_RESTART};
    const int ends[] = {SIGTERM, SIGINT, SIGHUP};
    for (size_t i = 0; i < COUNT_OF(ends); i++) sigaction(ends[i], &ending, NULL);
    pthread_t ear;
    if (is_started && pthread_create(&ear, NULL, hear, NULL) == 0) {
        pthread_detach(ear);
        cef_run_message_loop();
        drop_routes();
    }
    if (is_started) cef_shutdown();
    // The other processes of Chromium take a moment to let go.
    for (int i = 0; i < MOST_TRIES && !stays && is_there(profile); i++) {
        if (i) usleep(RETRY_MS * 1000);
        delete_folder(profile);
    }
    close(in_use);
    return !is_started;
}
// Names of files are UTF-8, and Chromium ends at one that the language of the session can't write. Some sessions have none.
static void write_utf8(void) {
    if (setlocale(LC_CTYPE, "") && !strcmp(nl_langinfo(CODESET), "UTF-8")) return;
    (void)unsetenv("LC_ALL");
    (void)setenv("LC_CTYPE", "C.UTF-8", 1);
}
int main(int count, char **words) {
    write_utf8();
    const char *hash = cef_api_hash(CEF_API_VERSION, 0);
    if (!hash || strcmp(hash, CEF_API_HASH_PLATFORM)) return 1;
    const cef_main_args_t args = {count, words};
    const int code = cef_execute_process(&args, &app, NULL);
    return code >= 0 ? code : run(&args);
}
