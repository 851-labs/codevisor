#include <dispatch/dispatch.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <mach/mach.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/event.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <unistd.h>

int BloodStartChild(const char *file, const char *mode, const char *home);
int BloodReaderReady(void);
void BloodInterruptReader(void);
int BloodStopChild(void);

static char Fixture[PATH_MAX];
static const char Home[] = "/Blood Fixture Home";
static int Probe;
static pid_t Launched;

static void Check(int passed, const char *function, int line, const char *condition) {
    if (passed) return;
    fprintf(stderr, "WorkerTests %s at line %d failed (%s)\n", function, line, condition);
    _exit(EXIT_FAILURE);
}

#define Require(condition) Check((condition), __func__, __LINE__, #condition)

static void IsolateStdio(void) {
    int ends[2];
    Require(pipe(ends) == 0);
    for (int fd = 0; fd <= 1; fd++) {
        if (ends[fd] == fd) continue;
        Require(dup2(ends[fd], fd) == fd);
        Require(close(ends[fd]) == 0);
    }
    Probe = fcntl(STDIN_FILENO, F_DUPFD, 32);
    Require(Probe >= 32 && fcntl(Probe, F_GETFD) == 0);
}

static void ExpectRestored(void) {
    Require(BloodReaderReady() == 0);
    int status;
    if (Launched > 1) {
        Require(waitpid(Launched, &status, WNOHANG) == -1 && errno == ECHILD);
        Launched = 0;
    }
    char cwd[PATH_MAX];
    Require(getcwd(cwd, sizeof(cwd)) && !strcmp(cwd, "/usr"));
    Require(fcntl(Probe, F_GETFD) == 0);

    char byte;
    Require(write(STDOUT_FILENO, "ab", 2) == 2);
    Require(read(Probe, &byte, 1) == 1 && byte == 'a');
    Require(read(STDIN_FILENO, &byte, 1) == 1 && byte == 'b');
}

static void ExpectLine(const char *expected) {
    char line[PATH_MAX + 1];
    size_t length = 0;
    for (;;) {
        char byte;
        Require(read(STDIN_FILENO, &byte, 1) == 1);
        if (byte == '\n') break;
        Require(length < sizeof(line) - 1);
        line[length++] = byte;
    }
    line[length] = 0;
    if (strcmp(line, expected)) fprintf(stderr, "Expected '%s', received '%s'\n", expected, line);
    Require(length == strlen(expected) && !strcmp(line, expected));
}

static int HasReceiveTimeout(void) {
    struct timeval timeout;
    socklen_t size = sizeof(timeout);
    Require(getsockopt(STDIN_FILENO, SOL_SOCKET, SO_RCVTIMEO, &timeout, &size) == 0);
    return timeout.tv_sec != 0 || timeout.tv_usec != 0;
}

static void Start(const char *mode) {
    Require(BloodStartChild(Fixture, mode, Home) == 1);
    Require(HasReceiveTimeout());
    int noSignal;
    socklen_t size = sizeof(noSignal);
    Require(getsockopt(STDOUT_FILENO, SOL_SOCKET, SO_NOSIGPIPE, &noSignal, &size) == 0 && noSignal);
    Require(write(STDOUT_FILENO, &Probe, sizeof(Probe)) == (ssize_t)sizeof(Probe));
    ExpectLine(Fixture);
    ExpectLine(mode);
    Require(recv(STDIN_FILENO, &Launched, sizeof(Launched), MSG_WAITALL) == (ssize_t)sizeof(Launched));
    Require(Launched > 1);
    Require(BloodReaderReady() == 1);
    Require(!HasReceiveTimeout());
}

static void TestMissingExecutable(void) {
    char missing[PATH_MAX];
    int size = snprintf(missing, sizeof(missing), "%s.missing", Fixture);
    Require(size > 0 && size < (int)sizeof(missing));
    struct stat status;
    Require(lstat(missing, &status) == -1 && errno == ENOENT);
    Require(BloodStartChild(missing, "exchange", Home) == 0);
}

static void Ping(void) {
    Require(write(STDOUT_FILENO, "ping\n", 5) == 5);
    ExpectLine("pong");
}

static void TestClosedStderr(void) {
    int original = dup(STDERR_FILENO);
    Require(original > STDERR_FILENO && close(STDERR_FILENO) == 0);
    int result = BloodStartChild(Fixture, "exchange", Home);
    Require(dup2(original, STDERR_FILENO) == STDERR_FILENO && close(original) == 0);
    Require(result == 1);
    Require(write(STDOUT_FILENO, &Probe, sizeof(Probe)) == sizeof(Probe));
    ExpectLine(Fixture);
    ExpectLine("exchange");
    Require(recv(STDIN_FILENO, &Launched, sizeof(Launched), MSG_WAITALL) == sizeof(Launched));
    Require(BloodReaderReady() == 1);
    Ping();
    Require(BloodStopChild() == 1);
}

static void TestDuplicateStart(void) {
    Start("exchange");
    Require(BloodStartChild(Fixture, "nonzero", Home) == 0);
    Ping();
    Require(BloodStopChild() == 1);
}

static void TestExitWithoutProcessEvents(void) {
    Start("exchange");
    Ping();
    struct rlimit original;
    Require(getrlimit(RLIMIT_NOFILE, &original) == 0);
    struct rlimit full = { .rlim_cur = STDERR_FILENO + 1, .rlim_max = original.rlim_max };
    Require(setrlimit(RLIMIT_NOFILE, &full) == 0);
    Require(kqueue() == -1 && errno == EMFILE);
    int clean = BloodStopChild();
    Require(setrlimit(RLIMIT_NOFILE, &original) == 0);
    Require(clean == 1);
}

static void TestNonzeroExit(void) {
    Start("nonzero");
    Ping();
    char byte;
    Require(read(STDIN_FILENO, &byte, 1) == 0);
    Require(BloodStopChild() == 0);
}

static int ObserveFixture(void) {
    ExpectLine("ready");
    pid_t pid = Launched;
    int queue = kqueue();
    Require(queue >= 0);
    struct kevent event;
    EV_SET(&event, pid, EVFILT_PROC, EV_ADD | EV_ONESHOT, NOTE_EXIT | NOTE_EXITSTATUS, 0, NULL);
    Require(kevent(queue, &event, 1, NULL, 0, NULL) == 0);
    return queue;
}

static void ExpectForcedStop(int queue, int expectedSignal) {
    struct timespec now = {0};
    struct kevent event;
    Require(kevent(queue, NULL, 0, &event, 1, &now) == 0);
    Require(BloodStopChild() == 0);
    Require(kevent(queue, NULL, 0, &event, 1, &now) == 1);
    Require(!(event.flags & EV_ERROR) && (event.fflags & NOTE_EXIT));
    int status = (int)event.data;
    Require(WIFSIGNALED(status) && WTERMSIG(status) == expectedSignal);
    Require(close(queue) == 0);
}

static void WaitForBlockedCall(thread_t thread) {
    thread_basic_info_data_t info;
    do {
        mach_msg_type_number_t count = THREAD_BASIC_INFO_COUNT;
        Require(thread_info(thread, THREAD_BASIC_INFO, (thread_info_t)&info, &count) == KERN_SUCCESS);
    } while (info.run_state != TH_STATE_WAITING);
}

static void InterruptBlockedIO(int fd) {
    thread_t caller = pthread_mach_thread_np(pthread_self());
    dispatch_semaphore_t entering = dispatch_semaphore_create(0);
    dispatch_semaphore_t blocked = dispatch_semaphore_create(0);
    dispatch_group_t interrupt = dispatch_group_create();
    dispatch_group_async(interrupt, dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
        Require(dispatch_semaphore_wait(entering, DISPATCH_TIME_FOREVER) == 0);
        WaitForBlockedCall(caller);
        dispatch_semaphore_signal(blocked);
        BloodInterruptReader();
    });

    char byte = 'x';
    dispatch_semaphore_signal(entering);
    if (fd == STDIN_FILENO) {
        Require(read(fd, &byte, 1) == 0);
    } else {
        Require(write(fd, &byte, 1) == -1 && errno == EPIPE);
    }
    Require(dispatch_semaphore_wait(blocked, DISPATCH_TIME_NOW) == 0);
    Require(dispatch_group_wait(interrupt, DISPATCH_TIME_FOREVER) == 0);
}

static void TestPartialResponse(void) {
    Start("partial");
    int queue = ObserveFixture();
    char prefix[3];
    Require(recv(STDIN_FILENO, prefix, sizeof(prefix), MSG_WAITALL) == (ssize_t)sizeof(prefix));
    Require(!memcmp(prefix, "par", sizeof(prefix)));
    Require(recv(STDIN_FILENO, prefix, 1, MSG_DONTWAIT) == -1 && errno == EAGAIN);
    InterruptBlockedIO(STDIN_FILENO);
    ExpectForcedStop(queue, SIGTERM);
}

static void FillOutput(void) {
    char data[4096] = {0};
    ssize_t count = send(STDOUT_FILENO, data, sizeof(data), MSG_DONTWAIT);
    Require(count > 0);
    while (count > 0) count = send(STDOUT_FILENO, data, sizeof(data), MSG_DONTWAIT);
    Require(count == -1 && errno == EAGAIN);
    do {
        count = send(STDOUT_FILENO, data, 1, MSG_DONTWAIT);
    } while (count == 1);
    Require(count == -1 && errno == EAGAIN);
}

static void TestBlockedWriteAndIgnoredShutdown(void) {
    Start("ignore shutdown");
    int queue = ObserveFixture();
    ExpectLine("not reading");
    int flags = fcntl(STDOUT_FILENO, F_GETFL);
    Require(flags >= 0 && fcntl(STDOUT_FILENO, F_SETFL, flags | O_NONBLOCK) == 0);
    FillOutput();
    Require(fcntl(STDOUT_FILENO, F_SETFL, flags) == 0);
    InterruptBlockedIO(STDOUT_FILENO);
    ExpectForcedStop(queue, SIGKILL);
}

static void TestFreshAttempt(void) {
    Start("exchange");
    Ping();
    BloodInterruptReader();
    Require(BloodStopChild() == 1);
}

static void Run(const char *name, void (*test)(void)) {
    dispatch_queue_t queue = dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0);
    dispatch_source_t guard = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, queue);
    dispatch_source_set_event_handler(guard, ^{
        fprintf(stderr, "WorkerTests timed out during %s\n", name);
        _exit(EXIT_FAILURE);
    });
    dispatch_source_set_timer(guard, dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC), DISPATCH_TIME_FOREVER, 0);
    dispatch_activate(guard);
    test();
    ExpectRestored();
    dispatch_source_cancel(guard);
}

int main(int argc, char **argv) {
    Require(argc == 2 && realpath(argv[1], Fixture) != NULL);
    Require(chdir("/usr") == 0);
    Require(setenv("HOME", "/Blood Parent", 1) == 0);
    Require(setenv("PATH", "/Blood Parent/bin", 1) == 0);
    Require(setenv("BLOOD_PARENT_ONLY", "private", 1) == 0);
    IsolateStdio();
    Run("missing executable", TestMissingExecutable);
    Run("closed stderr", TestClosedStderr);
    Run("duplicate start", TestDuplicateStart);
    Run("nonzero exit", TestNonzeroExit);
    Run("exit without process events", TestExitWithoutProcessEvents);
    Run("partial response", TestPartialResponse);
    Run("blocked write and ignored shutdown", TestBlockedWriteAndIgnoredShutdown);
    Run("fresh attempt", TestFreshAttempt);
    Require(close(Probe) == 0);
    return EXIT_SUCCESS;
}
