#import "answers.h"

#import <Security/Security.h>

static NSMutableDictionary *itemNamed(NSString *service, NSString *account) {
    return [@{
        (id)kSecClass : (id)kSecClassGenericPassword,
        (id)kSecAttrService : service,
        (id)kSecAttrAccount : account
    } mutableCopy];
}

static int64_t answerOf(OSStatus status) {
    switch (status) {
        case errSecSuccess: return StandinWorks;
        case errSecItemNotFound: return StandinMissing;
        case errSecInteractionNotAllowed:
        case errSecAuthFailed: return StandinRefused;
        default: return status;
    }
}

int64_t standin_keychain(const uint8_t *service, size_t serviceLength, const uint8_t *account, size_t accountLength) {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    SecKeychainSetUserInteractionAllowed(false);
#pragma clang diagnostic pop
    NSMutableDictionary *item = itemNamed(StandinText(service, serviceLength), StandinText(account, accountLength));
    NSMutableDictionary *question = [item mutableCopy];
    question[(id)kSecReturnData] = @YES;
    CFTypeRef value = NULL;
    OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)question, &value);
    if (status != errSecSuccess) return answerOf(status);
    NSDictionary *change = @{(id)kSecValueData : (__bridge_transfer NSData *)value};
    return answerOf(SecItemUpdate((__bridge CFDictionaryRef)item, (__bridge CFDictionaryRef)change));
}

int64_t standin_session(const uint8_t *service, size_t serviceLength, const uint8_t *address, size_t addressLength) {
    NSMutableDictionary *question = itemNamed(StandinText(service, serviceLength), @"session-token");
    question[(id)kSecReturnData] = @YES;
    CFTypeRef value = NULL;
    OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)question, &value);
    if (status != errSecSuccess) return answerOf(status);
    NSString *token = [[NSString alloc] initWithData:(__bridge_transfer NSData *)value encoding:NSUTF8StringEncoding];
    NSURL *url = [NSURL URLWithString:StandinText(address, addressLength)];
    NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url];
    request.timeoutInterval = 10;
    [request setValue:[@"Bearer " stringByAppendingString:token] forHTTPHeaderField:@"Authorization"];
    return StandinWait(^(void (^finish)(int64_t)) {
        [[NSURLSession.sharedSession dataTaskWithRequest:request
                                       completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
            if (error != nil) return finish(error.code);
            id said = [NSJSONSerialization JSONObjectWithData:data options:NSJSONReadingFragmentsAllowed error:nil];
            BOOL isSignedIn = [said isKindOfClass:NSDictionary.class] && said[@"user"] != nil;
            finish(isSignedIn ? StandinWorks : StandinRefused);
        }] resume];
    });
}

int64_t standin_preference(const uint8_t *key, size_t length) {
    return [NSUserDefaults.standardUserDefaults objectForKey:StandinText(key, length)] ? StandinWorks : StandinMissing;
}
