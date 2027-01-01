#import <Foundation/Foundation.h>
#import <Security/Security.h>

static NSString *const Identity = @"com.851labs.HerdMan";
static const int MostItems = 256;

int64_t cv_erasure_is_installed(void) {
    return [NSBundle.mainBundle.bundleIdentifier isEqualToString:Identity];
}

static void forgetSettings(void) {
    NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
    NSMutableDictionary *kept = [NSMutableDictionary new];
    for (NSString *name in @[@"CodevisorUsesStandaloneServer", @"CodevisorRunsInMenuBar", @"CodevisorRunsAsSandbox"]) {
        kept[name] = [defaults persistentDomainForName:Identity][name];
    }
    [defaults setPersistentDomain:kept forName:Identity];
}

static bool forgetSecrets(NSString *service) {
    NSDictionary *query = @{
        (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword, (__bridge id)kSecAttrService: service
    };
    for (int i = 0; i < MostItems; i++) {
        OSStatus status = SecItemDelete((__bridge CFDictionaryRef)query);
        if (status == errSecItemNotFound) return true;
        if (status != errSecSuccess) return false;
    }
    return false;
}

int64_t cv_erasure_forget(void) {
    if (!cv_erasure_is_installed()) return 1;
    @autoreleasepool {
        forgetSettings();
        bool isDone = true;
        for (NSString *service in @[
                 @"com.851labs.Codevisor.cloud-session", @"com.851labs.Codevisor.machine-token",
                 [Identity stringByAppendingString:@".browser.safe-storage"]
             ]) {
            isDone = forgetSecrets(service) && isDone;
        }
        return isDone;
    }
}
