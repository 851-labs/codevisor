#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/event.h>
#include <sys/socket.h>
#include <unistd.h>

static void Require(int condition, const char *message) {
    if (condition) return;
    dprintf(STDOUT_FILENO, "fixture failed at %s\n", message);
    _exit(EXIT_FAILURE);
}

static void CheckEnvironment(char **env) {
    int home = 0, path = 0, lang = 0, tmp = 0;
    for (; *env; env++) {
        if (!strcmp(*env, "HOME=/Blood Fixture Home")) home++;
        else if (!strcmp(*env, "PATH=/usr/bin:/bin")) path++;
        else if (!strncmp(*env, "LANG=", 5)) lang++;
        else if (!strncmp(*env, "TMPDIR=", 7)) tmp++;
        else Require(0, "unexpected environment entry");
    }
    Require(home == 1 && path == 1 && lang <= 1 && tmp <= 1, "environment counts");
}

static void CheckLaunch(int argc, char **env) {
    int probe;
    Require(recv(STDIN_FILENO, &probe, sizeof(probe), MSG_WAITALL) == (ssize_t)sizeof(probe), "probe");
    Require(probe > STDERR_FILENO && fcntl(probe, F_GETFD) == -1 && errno == EBADF, "inherited fd");
    Require(argc == 2, "argument count");
    char cwd[PATH_MAX];
    Require(getcwd(cwd, sizeof(cwd)) && !strcmp(cwd, "/"), "working directory");
    CheckEnvironment(env);
}

static int HoldOpen(int ignoreTerm) {
    Require(signal(SIGTERM, ignoreTerm ? SIG_IGN : SIG_DFL) != SIG_ERR, "TERM disposition");
    sigset_t term;
    Require(sigemptyset(&term) == 0 && sigaddset(&term, SIGTERM) == 0, "TERM mask");
    Require(sigprocmask(SIG_UNBLOCK, &term, NULL) == 0, "unblock TERM");

    pid_t parent = getppid();
    int queue = kqueue();
    Require(parent > 1 && queue >= 0, "parent monitor");
    struct kevent event;
    EV_SET(&event, parent, EVFILT_PROC, EV_ADD | EV_ONESHOT, NOTE_EXIT, 0, NULL);
    Require(kevent(queue, &event, 1, NULL, 0, NULL) == 0, "parent exit registration");

    Require(write(STDOUT_FILENO, "ready\n", 6) == 6, "ready");
    const char *gate = ignoreTerm ? "not reading\n" : "par";
    Require(write(STDOUT_FILENO, gate, strlen(gate)) == (ssize_t)strlen(gate), "gate");
    while (kevent(queue, NULL, 0, &event, 1, NULL) < 0 && errno == EINTR) {}
    return EXIT_FAILURE;
}

static int Exchange(int status) {
    char request[5];
    Require(recv(STDIN_FILENO, request, sizeof(request), MSG_WAITALL) == (ssize_t)sizeof(request), "request");
    Require(!memcmp(request, "ping\n", sizeof(request)), "ping");
    Require(write(STDOUT_FILENO, "pong\n", 5) == 5, "pong");
    if (status) return status;
    Require(read(STDIN_FILENO, request, 1) == 0, "shutdown EOF");
    return EXIT_SUCCESS;
}

int main(int argc, char **argv, char **env) {
    CheckLaunch(argc, env);
    Require(dprintf(STDOUT_FILENO, "%s\n%s\n", argv[0], argv[1]) > 0, "arguments");
    pid_t child = getpid();
    Require(write(STDOUT_FILENO, &child, sizeof(child)) == sizeof(child), "launched pid");
    if (!strcmp(argv[1], "exchange")) return Exchange(EXIT_SUCCESS);
    if (!strcmp(argv[1], "nonzero")) return Exchange(23);
    if (!strcmp(argv[1], "partial")) return HoldOpen(0);
    if (!strcmp(argv[1], "ignore shutdown")) return HoldOpen(1);
    Require(0, "unknown mode");
    return EXIT_FAILURE;
}
