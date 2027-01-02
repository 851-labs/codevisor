#include <stdint.h>

#ifdef __APPLE__
#include <CoreFoundation/CoreFoundation.h>
#include <dlfcn.h>
#include <string.h>

enum { Undecided = 0, Allowed = 1, Denied = 2 };

static uint64_t decision_without_asking(CFStringRef service) {
    typedef int32_t (*Preflight)(CFStringRef, CFDictionaryRef);
    void *tcc = dlopen("/System/Library/PrivateFrameworks/TCC.framework/TCC", RTLD_LAZY);
    Preflight preflight = tcc ? (Preflight)dlsym(tcc, "TCCAccessPreflight") : NULL;
    if (!preflight) return Undecided;
    int32_t answer = preflight(service, NULL);
    return answer == 0 ? Allowed : answer == 1 ? Denied : Undecided;
}

static bool is_id(const uint8_t *id, uint64_t size, const char *wanted) {
    return size == strlen(wanted) && memcmp(id, wanted, size) == 0;
}

uint64_t cv_profile_folder(const uint8_t *id, uint64_t size) {
    if (decision_without_asking(CFSTR("kTCCServiceSystemPolicyAllFiles")) == Allowed) return Allowed;
    if (is_id(id, size, "desktop")) return decision_without_asking(CFSTR("kTCCServiceSystemPolicyDesktopFolder"));
    if (is_id(id, size, "documents")) return decision_without_asking(CFSTR("kTCCServiceSystemPolicyDocumentsFolder"));
    if (is_id(id, size, "downloads")) return decision_without_asking(CFSTR("kTCCServiceSystemPolicyDownloadsFolder"));
    if (size < 7 || memcmp(id, "volume:", 7) != 0) return Undecided;
    uint64_t removable = decision_without_asking(CFSTR("kTCCServiceSystemPolicyRemovableVolumes"));
    uint64_t network = decision_without_asking(CFSTR("kTCCServiceSystemPolicyNetworkVolumes"));
    return removable == network ? removable : Undecided;
}
#else
uint64_t cv_profile_folder(const uint8_t *id, uint64_t size) { (void)id; (void)size; return 0; }
#endif
