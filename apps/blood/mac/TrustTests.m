#import <Foundation/Foundation.h>
#import <Security/Security.h>
#include <stdio.h>
#include <stdlib.h>

BOOL BloodVerifyReader(NSString *contents);

static void Require(BOOL condition, const char *message) {
    if (condition) return;
    fprintf(stderr, "%s\n", message);
    exit(EXIT_FAILURE);
}

static NSString *StandaloneCodePath(void) {
    SecCodeRef caller = NULL;
    Require(SecCodeCopySelf(kSecCSDefaultFlags, &caller) == errSecSuccess, "Cannot identify the test process");
    CFURLRef path = NULL;
    OSStatus status = SecCodeCopyPath(caller, kSecCSDefaultFlags, &path);
    CFRelease(caller);
    Require(status == errSecSuccess, "Cannot locate the test executable");

    NSURL *url = (__bridge_transfer NSURL *)path;
    Require(url.isFileURL && [url.path hasPrefix:@"/"], "Expected an absolute test executable path");
    return url.path;
}

static void TestInvalidInputs(void) {
    Require(!BloodVerifyReader(nil), "Accepted nil");
    Require(!BloodVerifyReader((id)NSNull.null), "Accepted a non-string");
    for (NSString *invalid in @[@"", @"Contents", @"./Contents", @"Blood.app/Contents",
                               @"~/Blood.app/Contents", @"file:///Blood.app/Contents"]) {
        Require(!BloodVerifyReader(invalid), "Accepted a non-absolute filesystem path");
    }
}

static void TestOtherLocations(NSString *root) {
    Require(!BloodVerifyReader(root), "Accepted the code root as Contents");
    NSString *embeddedNull = [NSString stringWithFormat:@"/Contents%C/Contents", (unichar)0];
    for (NSString *suffix in @[@"/Contents/", @"/contents", @"//Contents", @"/./Contents",
                              @"/Contents/../Contents", @"/Other.app/Contents", @"/Contents/Helpers/CodevisorReader",
                              @"/Contents/Frameworks/BloodImaging.node", embeddedNull]) {
        NSString *candidate = [root stringByAppendingString:suffix];
        Require(!BloodVerifyReader(candidate), "Accepted an alias, nested file, or foreign Contents path");
    }
}

int main(void) {
    @autoreleasepool {
        TestInvalidInputs();
        NSString *root = StandaloneCodePath();
        TestOtherLocations(root);
        NSString *contents = [root stringByAppendingPathComponent:@"Contents"];
        Require(!BloodVerifyReader(contents), "Trusted the standalone test executable as the packaged Blood app");
    }
    return EXIT_SUCCESS;
}
