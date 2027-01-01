#include <stdint.h>

#ifdef __APPLE__
#include <CoreFoundation/CoreFoundation.h>

static CFStringRef flag_name(const uint8_t *name, uint64_t size) {
    CFBundleRef app = CFBundleGetMainBundle();
    if (!app || !CFBundleGetIdentifier(app)) return NULL;
    return CFStringCreateWithBytes(NULL, name, (CFIndex)size, kCFStringEncodingUTF8, false);
}

uint64_t cv_profile_flag(const uint8_t *name, uint64_t size) {
    CFStringRef key = flag_name(name, size);
    if (!key) return 0;
    Boolean is_on = CFPreferencesGetAppBooleanValue(key, kCFPreferencesCurrentApplication, NULL);
    CFRelease(key);
    return is_on ? 2 : 1;
}

uint64_t cv_profile_set_flag(const uint8_t *name, uint64_t size, uint64_t value) {
    CFStringRef key = flag_name(name, size);
    if (!key) return 0;
    CFBooleanRef wanted = value == 2 ? kCFBooleanTrue : value == 1 ? kCFBooleanFalse : NULL;
    CFPreferencesSetAppValue(key, wanted, kCFPreferencesCurrentApplication);
    CFRelease(key);
    return CFPreferencesAppSynchronize(kCFPreferencesCurrentApplication) ? 1 : 0;
}
#else
uint64_t cv_profile_flag(const uint8_t *name, uint64_t size) { (void)name; (void)size; return 0; }
uint64_t cv_profile_set_flag(const uint8_t *name, uint64_t size, uint64_t value) {
    (void)name; (void)size; (void)value;
    return 0;
}
#endif
