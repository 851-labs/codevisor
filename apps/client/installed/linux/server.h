#pragma once

#include <limits.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <unistd.h>

#ifndef INSTALLED
#define INSTALLED "/usr/lib/codevisor"
#endif
#define STARTER INSTALLED "/codevisor-app"
#define COMMAND "/usr/bin/codevisor"
#define SERVER_NAME "codevisor-server"
#define COMMAND_NAME "codevisor"

enum Holder { Nobody, OurServer, PersonsServer };

static inline long long number_in(const char *path, const char *name) {
    char text[4096];
    FILE *file = fopen(path, "re");
    if (!file) return 0;
    text[fread(text, 1, sizeof text - 1, file)] = 0;
    fclose(file);
    const char *at = name ? strstr(text, name) : text;
    if (!at) return 0;
    at += name ? strlen(name) : 0;
    at += strspn(at, " \t\r\n\":");
    char *end;
    const long long number = strtoll(at, &end, 10);
    return end > at && number > 0 ? number : 0;
}

static inline long long build_in(const char *folder) {
    char path[PATH_MAX];
    const int length = snprintf(path, sizeof path, "%s/BUILD.json", folder);
    return length > 0 && (size_t)length < sizeof path ? number_in(path, "\"buildNumber\"") : 0;
}

static inline bool program_of(pid_t process, char path[static PATH_MAX]) {
    char link[32];
    snprintf(link, sizeof link, "/proc/%d/exe", process);
    const ssize_t length = readlink(link, path, PATH_MAX - 1);
    if (length <= 0) return false;
    path[length] = 0;
    return true;
}

static inline bool is_server(pid_t process) {
    char path[32], words[256];
    snprintf(path, sizeof path, "/proc/%d/cmdline", process);
    FILE *file = fopen(path, "re");
    if (!file) return false;
    const size_t length = fread(words, 1, sizeof words - 1, file);
    fclose(file);
    words[length] = 0;
    const char *name = strrchr(words, '/');
    name = name ? name + 1 : words;
    if (strncmp(name, SERVER_NAME, sizeof SERVER_NAME - 1) == 0) return true;
    for (size_t at = 0; at < length; at += strlen(words + at) + 1)
        if (strcmp(words + at, "serve") == 0) return true;
    return false;
}

static inline enum Holder holder_of(const char *data, pid_t *process) {
    char path[PATH_MAX];
    const int length = snprintf(path, sizeof path, "%s/codevisor-server.sqlite.server-owner.json", data);
    if (length <= 0 || (size_t)length >= sizeof path) return Nobody;
    const long long owner = number_in(path, "\"pid\"");
    if (owner <= 1 || owner > INT_MAX || !is_server((pid_t)owner)) return Nobody;
    *process = (pid_t)owner;
    if (!program_of(*process, path)) return PersonsServer;
    const bool is_packaged = strncmp(path, INSTALLED "/", sizeof INSTALLED) == 0;
    return is_packaged || strstr(path, "/.codevisor/versions/linux-") ? OurServer : PersonsServer;
}
