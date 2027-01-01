#define _GNU_SOURCE
#include "server.h"

#include <fcntl.h>
#include <pthread.h>
#include <spawn.h>
#include <stdatomic.h>
#include <stdint.h>
#include <sys/wait.h>

extern char **environ;

enum Answer { Pending, Started, TurnedOff, Refused };
enum Unit { NoManager, NoUnit, Masked, Packaged, PersonsUnit };

static constexpr size_t LONGEST_ANSWER = 1024;
static _Atomic(int64_t) g_answer;
static char g_unit[128];

static int run(char *const words[], char answer[static LONGEST_ANSWER]) {
    int ends[2];
    answer[0] = 0;
    if (pipe2(ends, O_CLOEXEC)) return -1;
    posix_spawn_file_actions_t files;
    posix_spawn_file_actions_init(&files);
    posix_spawn_file_actions_addopen(&files, STDIN_FILENO, "/dev/null", O_RDONLY, 0);
    posix_spawn_file_actions_adddup2(&files, ends[1], STDOUT_FILENO);
    posix_spawn_file_actions_addopen(&files, STDERR_FILENO, "/dev/null", O_WRONLY, 0);
    pid_t process;
    const int trouble = posix_spawnp(&process, words[0], &files, nullptr, words, environ);
    posix_spawn_file_actions_destroy(&files);
    close(ends[1]);
    size_t length = 0;
    ssize_t part = 1;
    while (!trouble && part > 0) {
        char rest[256];
        part = read(ends[0], rest, sizeof rest);
        for (ssize_t i = 0; i < part && length + 1 < LONGEST_ANSWER; i++) answer[length++] = rest[i];
    }
    answer[length] = 0;
    close(ends[0]);
    int status;
    if (trouble || waitpid(process, &status, 0) != process) return -1;
    return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}

static bool order(const char *what) {
    char answer[LONGEST_ANSWER];
    return run((char *[]){"systemctl", "--user", (char *)what, g_unit, nullptr}, answer) == 0;
}

static enum Unit unit_now(void) {
    char answer[LONGEST_ANSWER];
    char *const question[] = {"systemctl", "--user", "show", "-p", "LoadState", "-p", "FragmentPath", g_unit, nullptr};
    if (run(question, answer) != 0) return NoManager;
    if (strstr(answer, "LoadState=masked")) return Masked;
    if (!strstr(answer, "LoadState=loaded")) return NoUnit;
    return strstr(answer, "FragmentPath=/usr/lib/") || strstr(answer, "FragmentPath=/lib/") ? Packaged : PersonsUnit;
}

static bool start_alone(void) {
    const pid_t process = fork();
    if (process == 0) {
        setsid();
        if (fork() != 0) _exit(0);
        const int nowhere = open("/dev/null", O_RDWR);
        for (int stream = STDIN_FILENO; stream <= STDERR_FILENO; stream++) dup2(nowhere, stream);
        execl(STARTER, STARTER, "--server-in-background", nullptr);
        _exit(1);
    }
    int status;
    return process > 0 && waitpid(process, &status, 0) == process && access(STARTER, X_OK) == 0;
}

static enum Answer start(void) {
    switch (getenv("CODEVISOR_DATA_DIR") ? NoManager : unit_now()) {
    case NoManager:
    case NoUnit: return start_alone() ? Started : Refused;
    case Masked: return TurnedOff;
    case PersonsUnit: return order("start") ? Started : Refused;
    case Packaged:
        order("enable");
        return order("restart") ? Started : Refused;
    }
    return Refused;
}

static void *start_beside(void *) {
    atomic_store(&g_answer, start());
    return nullptr;
}

void installed_start_agent(const uint8_t *name, size_t length) {
    if (length >= sizeof g_unit) length = sizeof g_unit - 1;
    memcpy(g_unit, name, length);
    g_unit[length] = 0;
    atomic_store(&g_answer, Pending);
    pthread_t thread;
    if (pthread_create(&thread, nullptr, start_beside, nullptr)) atomic_store(&g_answer, Refused);
    else pthread_detach(thread);
}

int64_t installed_agent_answer(void) { return atomic_load(&g_answer); }

int64_t installed_has_own_server(const uint8_t *data, size_t length) {
    char folder[PATH_MAX];
    if (length >= sizeof folder) return 0;
    memcpy(folder, data, length);
    folder[length] = 0;
    pid_t process;
    return holder_of(folder, &process) == PersonsServer;
}
