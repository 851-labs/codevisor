#import <AppKit/AppKit.h>
#include <fcntl.h>
#include <libproc.h>
#include <mach/mach_time.h>
#include <pwd.h>
#include <signal.h>
#include <stdatomic.h>
#include <sys/file.h>
#include <unistd.h>

static NSString *const Identity = @"com.851labs.HerdMan";
static const NSTimeInterval LongestHandOver = 5;
static const useconds_t LookEvery = 50 * 1000;

static NSString *textOf(const uint8_t *bytes, size_t length) {
    return [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
}

int64_t installed_build(void) {
    NSBundle *app = NSBundle.mainBundle;
    if (![app.bundleIdentifier isEqualToString:Identity]) return 0;
    return [[app objectForInfoDictionaryKey:@"CFBundleVersion"] integerValue];
}

static bool lockWithin(int file, NSTimeInterval limit) {
    NSTimeInterval end = NSProcessInfo.processInfo.systemUptime + limit;
    while (flock(file, LOCK_EX | LOCK_NB) != 0) {
        if (errno != EWOULDBLOCK || NSProcessInfo.processInfo.systemUptime >= end) return false;
        usleep(LookEvery);
    }
    return true;
}

static bool showOther(void) {
    for (NSRunningApplication *app in [NSRunningApplication runningApplicationsWithBundleIdentifier:Identity]) {
        if (app.processIdentifier == getpid() || app.terminated) continue;
        [app activateWithOptions:NSApplicationActivateAllWindows];
        return true;
    }
    return false;
}

int64_t installed_claim(const uint8_t *path, size_t length) {
    int file = open(textOf(path, length).fileSystemRepresentation, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (file < 0) return 0;
    if (lockWithin(file, 0)) return 1;
    if (!showOther() && lockWithin(file, LongestHandOver)) return 1;
    close(file);
    return 0;
}

int64_t installed_has_own_server(const uint8_t *data, size_t length) {
    (void)data;
    (void)length;
    return [NSUserDefaults.standardUserDefaults boolForKey:@"CodevisorUsesStandaloneServer"];
}

size_t installed_info(const uint8_t *name, size_t length, uint8_t *out, size_t room) {
    id value = [NSBundle.mainBundle objectForInfoDictionaryKey:textOf(name, length)];
    if (![value isKindOfClass:NSString.class]) return 0;
    NSData *text = [value dataUsingEncoding:NSUTF8StringEncoding];
    if (text.length > room) return 0;
    [text getBytes:out length:text.length];
    return text.length;
}

int64_t installed_can_replace(const uint8_t *path, size_t length) {
    NSString *folder = textOf(path, length);
    const char *parent = folder.stringByDeletingLastPathComponent.fileSystemRepresentation;
    return access(parent, W_OK) == 0 && access(folder.fileSystemRepresentation, W_OK) == 0;
}

static NSString *quoted(NSString *text) {
    NSString *safe = [text stringByReplacingOccurrencesOfString:@"\\" withString:@"\\\\"];
    return [NSString stringWithFormat:@"\"%@\"", [safe stringByReplacingOccurrencesOfString:@"\"" withString:@"\\\""]];
}

extern char **environ;

static void withSystemEnvironment(void (^work)(void)) {
    static char *values[6];
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        size_t count = 0;
        values[count++] = "PATH=/usr/bin:/bin:/usr/sbin:/sbin";
        struct passwd *person = getpwuid(getuid());
        if (person) {
            if (asprintf(&values[count], "HOME=%s", person->pw_dir) > 0) count++;
            if (asprintf(&values[count], "USER=%s", person->pw_name) > 0) count++;
            if (asprintf(&values[count], "LOGNAME=%s", person->pw_name) > 0) count++;
        }
        char folder[PATH_MAX];
        size_t length = confstr(_CS_DARWIN_USER_TEMP_DIR, folder, sizeof folder);
        if (length > 0 && length <= sizeof folder && asprintf(&values[count], "TMPDIR=%s", folder) > 0) count++;
        values[count] = NULL;
    });
    char **inherited = environ;
    environ = values;
    work();
    environ = inherited;
}

int64_t installed_run_as_admin(const uint8_t *command, size_t length, const uint8_t *words, size_t count,
                               uint8_t *out, size_t room) {
    NSString *source = [NSString stringWithFormat:@"do shell script %@ with prompt %@ with administrator privileges",
                        quoted(textOf(command, length)), quoted(textOf(words, count))];
    __block NSDictionary *trouble = nil;
    __block BOOL ran = NO;
    void (^ask)(void) = ^{
        withSystemEnvironment(^{
            NSDictionary *said = nil;
            ran = [[[NSAppleScript alloc] initWithSource:source] executeAndReturnError:&said] != nil;
            trouble = said;
        });
    };
    if (NSThread.isMainThread) ask(); else dispatch_sync(dispatch_get_main_queue(), ask);
    if (ran) return 0;
    if ([trouble[NSAppleScriptErrorNumber] integerValue] == userCanceledErr) return 1;
    NSString *why = trouble[NSAppleScriptErrorMessage];
    NSUInteger used = 0;
    [why getBytes:out maxLength:room usedLength:&used encoding:NSUTF8StringEncoding options:0
            range:NSMakeRange(0, why.length) remainingRange:NULL];
    return 2 + (int64_t)used;
}

int64_t installed_runs_in(const uint8_t *unit, size_t length) {
    (void)unit;
    (void)length;
    return 0;
}

int64_t installed_is_own(int64_t process) {
    char path[PROC_PIDPATHINFO_MAXSIZE];
    if (process <= 1 || proc_pidpath((pid_t)process, path, sizeof path) <= 0) return 0;
    return [@(path) hasPrefix:[NSBundle.mainBundle.bundlePath stringByAppendingString:@"/"]];
}

int64_t installed_has_window(void) {
    static atomic_bool isAsked, isThere;
    if (!atomic_exchange(&isAsked, true)) {
        dispatch_async(dispatch_get_main_queue(), ^{
            atomic_store(&isThere, NSApp.windows.count > 0);
            atomic_store(&isAsked, false);
        });
    }
    return atomic_load(&isThere);
}

static const uint64_t BeforeFirstLineNs = 8 * NSEC_PER_MSEC;

static uint64_t nanoseconds(uint64_t ticks) {
    static mach_timebase_info_data_t base;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ mach_timebase_info(&base); });
    return ticks * base.numer / base.denom;
}

int64_t installed_server_work(void) {
    NSString *folder = [NSBundle.mainBundle.bundlePath stringByAppendingString:@"/Contents/Resources/server/"];
    int room = proc_listallpids(NULL, 0) + 64;
    NSMutableData *all = [NSMutableData dataWithLength:(size_t)room * sizeof(pid_t)];
    pid_t *processes = all.mutableBytes;
    int count = proc_listallpids(processes, (int)all.length);
    uint64_t work = 0;
    for (int i = 0; i < count; i++) {
        char path[PROC_PIDPATHINFO_MAXSIZE];
        struct rusage_info_v2 spent;
        if (proc_pidpath(processes[i], path, sizeof path) <= 0 || ![@(path) hasPrefix:folder]) continue;
        bool isRunner = !strstr(path, "/bin/");
        if (isRunner) continue;
        if (proc_pid_rusage(processes[i], RUSAGE_INFO_V2, (rusage_info_t *)&spent) != 0) continue;
        uint64_t time = nanoseconds(spent.ri_user_time + spent.ri_system_time);
        if (time < BeforeFirstLineNs) return -1;
        work += (spent.ri_diskio_bytesread + spent.ri_diskio_byteswritten) / 1000000 + time / NSEC_PER_SEC;
    }
    return (int64_t)work;
}

void installed_quit_without_asking(void) { signal(SIGTERM, SIG_DFL); }
