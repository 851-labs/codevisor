#define _GNU_SOURCE
#include "server.h"

#include <errno.h>
#include <fcntl.h>
#include <sys/stat.h>

static char g_version[PATH_MAX] = INSTALLED "/app";

static bool join(char out[static PATH_MAX], const char *folder, const char *name) {
    const int length = snprintf(out, PATH_MAX, "%s/%s", folder, name);
    return length > 0 && length < PATH_MAX;
}

static bool folder_of(char out[static PATH_MAX], const char *variable, const char *usual) {
    const char *given = getenv(variable), *home = getenv("HOME");
    if (given && given[0] == '/') return realpath(given, out) != nullptr || snprintf(out, PATH_MAX, "%s", given) < PATH_MAX;
    return home && home[0] == '/' && join(out, home, usual);
}

static void choose_version(void) {
    const char *home = getenv("HOME");
    char pointer[PATH_MAX], name[64], folder[PATH_MAX];
    if (!home || home[0] != '/' || !join(pointer, home, ".codevisor/linux-build")) return;
    const long long build = number_in(pointer, nullptr);
    if (build <= build_in(g_version)) return;
    snprintf(name, sizeof name, ".codevisor/versions/linux-%lld", build);
    if (join(folder, home, name) && build_in(folder) == build) memcpy(g_version, folder, sizeof folder);
}

static void log_to_file(void) {
    char logs[PATH_MAX], file[PATH_MAX];
    if (!folder_of(logs, "CODEVISOR_LOGS_DIR", ".codevisor/logs") || !join(file, logs, "server.log")) return;
    for (char *at = logs + 1; *at; at++)
        if (*at == '/') { *at = 0; mkdir(logs, 0755); *at = '/'; }
    mkdir(logs, 0755);
    const int out = open(file, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0644);
    if (out < 0) return;
    dup2(out, STDOUT_FILENO);
    dup2(out, STDERR_FILENO);
}

static int start_server(void) {
    char data[PATH_MAX], program[PATH_MAX], database[PATH_MAX], upgrade[PATH_MAX], request[PATH_MAX], other[PATH_MAX];
    if (!folder_of(data, "CODEVISOR_DATA_DIR", ".codevisor/data") || !join(program, g_version, "bin/" SERVER_NAME) ||
        !join(database, data, "codevisor-server.sqlite") || !join(upgrade, data, "data-upgrade.json") ||
        !join(request, data, "app-update-request.json")) {
        fputs("Codevisor: the folder of the server's data isn't known, as there is no HOME\n", stderr);
        return 1;
    }
    pid_t process = 0;
    const enum Holder holder = holder_of(data, &process);
    char real[PATH_MAX];
    const bool is_same = holder == OurServer && program_of(process, other) && realpath(program, real) && strcmp(other, real) == 0;
    if (holder == PersonsServer || is_same) {
        fprintf(stderr, "Codevisor: process %d is the server of this data already\n", process);
        return 0;
    }
    if (holder == OurServer) kill(process, SIGTERM);
    setenv("CODEVISOR_APP_HOSTED", "1", true);
    setenv("CODEVISOR_APP_UPDATE_REQUEST_PATH", request, true);
    execl(program, SERVER_NAME, "serve", "--host", "0.0.0.0", "--db", database, "--upgrade-status", upgrade, "--auth",
          "token", "--kind", "local", "--service-managed", "1", nullptr);
    fprintf(stderr, "Codevisor: %s can't be started: %s\n", program, strerror(errno));
    return 1;
}

static int run_terminal_command(char **words) {
    char data[PATH_MAX], program[PATH_MAX], request[PATH_MAX];
    if (folder_of(data, "CODEVISOR_DATA_DIR", ".codevisor/data") && join(request, data, "app-update-request.json"))
        setenv("CODEVISOR_APP_UPDATE_REQUEST_PATH", request, true);
    setenv("CODEVISOR_APP_HOSTED", "1", true);
    setenv("CODEVISOR_APP_STARTER", STARTER, true);
    if (join(program, g_version, "bin/" COMMAND_NAME)) execv(program, words);
    fprintf(stderr, "Codevisor: %s can't be started: %s\n", program, strerror(errno));
    return 1;
}

int main(int count, char **words) {
    choose_version();
    const char *slash = count > 0 ? strrchr(words[0], '/') : nullptr;
    if (count > 0 && strcmp(slash ? slash + 1 : words[0], COMMAND_NAME) == 0) return run_terminal_command(words);
    const char *first = count > 1 ? words[1] : "";
    if (strcmp(first, "--server-in-background") == 0) log_to_file();
    if (strcmp(first, "--server-in-background") == 0 || strcmp(first, "--server") == 0) return start_server();

    char program[PATH_MAX];
    if (join(program, g_version, "bin/codevisor-app")) execv(program, words);
    fprintf(stderr, "Codevisor: %s can't be started: %s\n", program, strerror(errno));
    return 1;
}
