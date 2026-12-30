#import "CloudIdentity.h"
#import <Security/Security.h>

static NSDictionary *SessionQuery(void) {
    return @{
        (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
        (__bridge id)kSecAttrService: @"com.851labs.Codevisor.Blood.cloud-session",
        (__bridge id)kSecAttrAccount: @"blood-personal:https://cloud.codevisor.dev"
    };
}

static BOOL NonemptyString(id value) {
    return [value isKindOfClass:NSString.class] && [value length] > 0;
}

static BOOL ValidSession(NSDictionary *record) {
    if (![record isKindOfClass:NSDictionary.class] || record.count != 2) return NO;
    return NonemptyString(record[@"userId"]) && NonemptyString(record[@"token"]);
}

static BOOL SessionStatus(OSStatus status, NSError **error) {
    if (status == errSecSuccess) return YES;
    if (error) *error = [NSError errorWithDomain:NSOSStatusErrorDomain code:status userInfo:nil];
    return NO;
}

static OSStatus StoreSession(NSData *data) {
    NSDictionary *query = SessionQuery();
    NSDictionary *attributes = @{(__bridge id)kSecValueData: data};
    OSStatus status = SecItemUpdate((__bridge CFDictionaryRef)query, (__bridge CFDictionaryRef)attributes);
    if (status != errSecItemNotFound) return status;

    NSMutableDictionary *item = [query mutableCopy];
    [item addEntriesFromDictionary:attributes];
    status = SecItemAdd((__bridge CFDictionaryRef)item, NULL);
    if (status != errSecDuplicateItem) return status;

    return SecItemUpdate((__bridge CFDictionaryRef)query, (__bridge CFDictionaryRef)attributes);
}

@implementation BloodCloudIdentity

- (instancetype)init {
    return [super init];
}

- (NSDictionary *)session:(NSError **)error {
    if (error) *error = nil;
    NSMutableDictionary *query = [SessionQuery() mutableCopy];
    query[(__bridge id)kSecReturnData] = @YES;
    query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;

    CFTypeRef result = NULL;
    OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
    NSData *data = CFBridgingRelease(result);
    if (status == errSecItemNotFound) return nil;
    if (!SessionStatus(status, error)) return nil;

    NSDictionary *record = nil;
    if ([data isKindOfClass:NSData.class]) {
        record = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    }
    if (ValidSession(record)) return record;

    SessionStatus(errSecDecode, error);
    return nil;
}

- (BOOL)save:(NSDictionary *)record error:(NSError **)error {
    if (!ValidSession(record)) return SessionStatus(errSecParam, error);
    NSData *data = [NSJSONSerialization dataWithJSONObject:record options:0 error:NULL];
    if (!data) return SessionStatus(errSecParam, error);
    return SessionStatus(StoreSession(data), error);
}

- (BOOL)clear:(NSError **)error {
    OSStatus status = SecItemDelete((__bridge CFDictionaryRef)SessionQuery());
    if (status == errSecItemNotFound) return YES;
    return SessionStatus(status, error);
}

@end
