#import <Foundation/Foundation.h>
#include <pwd.h>
#include <stdint.h>
#include <unistd.h>

BOOL BloodVerifyReader(NSString *contents);
int BloodStartChild(const char *file, const char *mode, const char *home);
int BloodStopChild(void);
void BloodEnableDeviceReset(const char *home);
void BloodFinishDeviceReset(BOOL clean);
int BloodCheckChild(const char *path);

static NSString *VerifiedReader(void) {
    NSString *contents = [NSBundle.mainBundle.bundlePath stringByAppendingPathComponent:@"Contents"];
    if (!BloodVerifyReader(contents)) return nil;
    return [contents stringByAppendingPathComponent:@"Helpers/CodevisorReader"];
}

uint64_t codevisor_check_reader(void) {
    @autoreleasepool {
        NSString *path = VerifiedReader();
        return path && BloodCheckChild(path.fileSystemRepresentation);
    }
}

uint64_t codevisor_start_reader(uint64_t choice) {
    @autoreleasepool {
        if (choice != 1 && choice != 2) return 0;
        NSString *path = VerifiedReader();
        if (!path) return 0;
        struct passwd entry;
        struct passwd *record = NULL;
        char buffer[16384];
        if (getpwuid_r(getuid(), &entry, buffer, sizeof(buffer), &record) || !record) return 0;
        const char *mode = choice == 1 ? "read-only" : "interactive";
        if (!BloodStartChild(path.fileSystemRepresentation, mode, entry.pw_dir)) return 0;
        BloodEnableDeviceReset(entry.pw_dir);
        return 1;
    }
}

void codevisor_stop_reader(void) {
    @autoreleasepool {
        BOOL stopped = BloodStopChild() == 1;
        BloodFinishDeviceReset(stopped);
        BloodEnableDeviceReset(NULL);
    }
}
