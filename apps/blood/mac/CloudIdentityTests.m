#import "CloudIdentity.h"
#import <Security/Security.h>
#include <assert.h>

@interface TestKeychain : NSObject
@property(nonatomic, strong) id value;
@property(nonatomic, copy) NSData *concurrentInsert;
@property(nonatomic, copy) NSDictionary *readQuery;
@property(nonatomic, copy) NSDictionary *updateQuery;
@property(nonatomic, copy) NSDictionary *attributes;
@property(nonatomic, copy) NSDictionary *insert;
@property(nonatomic, copy) NSDictionary *deleteQuery;
@property(nonatomic) NSUInteger updates;
@property(nonatomic) NSUInteger adds;
@property(nonatomic) OSStatus readError;
@property(nonatomic) OSStatus updateError;
@property(nonatomic) OSStatus addError;
@property(nonatomic) OSStatus deleteError;
@end

@implementation TestKeychain
@end

static TestKeychain *store;

static OSStatus TestRead(CFDictionaryRef query, CFTypeRef *result) {
    store.readQuery = (__bridge NSDictionary *)query;
    if (store.readError) return store.readError;
    if (!store.value) return errSecItemNotFound;
    *result = CFBridgingRetain(store.value);
    return errSecSuccess;
}

static OSStatus TestUpdate(CFDictionaryRef query, CFDictionaryRef attributes) {
    store.updates++;
    store.updateQuery = (__bridge NSDictionary *)query;
    store.attributes = (__bridge NSDictionary *)attributes;
    if (store.updateError) return store.updateError;
    if (!store.value) return errSecItemNotFound;
    store.value = store.attributes[(__bridge id)kSecValueData];
    return errSecSuccess;
}

static OSStatus TestAdd(CFDictionaryRef item, CFTypeRef *result) {
    assert(result == NULL);
    store.adds++;
    store.insert = (__bridge NSDictionary *)item;
    if (store.addError) return store.addError;
    if (store.concurrentInsert) store.value = store.concurrentInsert;
    if (store.value) return errSecDuplicateItem;
    store.value = store.insert[(__bridge id)kSecValueData];
    return errSecSuccess;
}

static OSStatus TestDelete(CFDictionaryRef query) {
    store.deleteQuery = (__bridge NSDictionary *)query;
    if (store.deleteError) return store.deleteError;
    if (!store.value) return errSecItemNotFound;
    store.value = nil;
    return errSecSuccess;
}

#define SecItemCopyMatching TestRead
#define SecItemUpdate TestUpdate
#define SecItemAdd TestAdd
#define SecItemDelete TestDelete
#import "CloudIdentity.m"

static NSDictionary *TestRecord(void) {
    return @{@"userId": @"person-1", @"token": @"fixture-token"};
}

static void CheckQueries(void) {
    NSDictionary *base = @{
        (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
        (__bridge id)kSecAttrService: @"com.851labs.Codevisor.Blood.cloud-session",
        (__bridge id)kSecAttrAccount: @"blood-personal:https://cloud.codevisor.dev"
    };
    assert([store.updateQuery isEqual:base]);
    assert([store.deleteQuery isEqual:base]);

    NSMutableDictionary *read = [base mutableCopy];
    read[(__bridge id)kSecReturnData] = @YES;
    read[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
    assert([store.readQuery isEqual:read]);

    NSDictionary *attributes = @{
        (__bridge id)kSecValueData: store.value
    };
    assert([store.attributes isEqual:attributes]);
    NSMutableDictionary *insert = [base mutableCopy];
    [insert addEntriesFromDictionary:attributes];
    assert([store.insert isEqual:insert]);
}

static void CheckLifecycle(void) {
    store = [TestKeychain new];
    BloodCloudIdentity *identity = [BloodCloudIdentity new];
    NSError *error = nil;
    assert(![identity session:&error] && !error);
    assert([identity clear:&error] && !error);

    assert([identity save:TestRecord() error:&error] && !error);
    assert(store.updates == 1 && store.adds == 1);
    assert([store.value isKindOfClass:NSData.class]);
    assert([[NSJSONSerialization JSONObjectWithData:store.value options:0 error:NULL] isEqual:TestRecord()]);
    assert([[[BloodCloudIdentity new] session:&error] isEqual:TestRecord()] && !error);
    CheckQueries();

    NSDictionary *next = @{@"userId": @"person-2", @"token": @"replacement"};
    assert([identity save:next error:NULL]);
    assert(store.updates == 2 && store.adds == 1);
    assert([[identity session:NULL] isEqual:next]);
    assert([identity clear:NULL]);
    assert(![identity session:&error] && !error);
    assert([identity clear:NULL]);
}

static void CheckError(NSError *error, OSStatus status) {
    assert([error.domain isEqual:NSOSStatusErrorDomain]);
    assert(error.code == status);
    assert(error.userInfo.count == 0);
}

static void CheckInvalidRecords(void) {
    NSArray *invalid = @[
        @{},
        @{@"userId": @"person"},
        @{@"token": @"fixture"},
        @{@"userId": @"", @"token": @"fixture"},
        @{@"userId": @"person", @"token": @""},
        @{@"userId": @42, @"token": @"fixture"},
        @{@"userId": @"person", @"token": NSNull.null},
        @{@"userId": @"person", @"token": @"fixture", @"origin": @"https://example.invalid"},
        @{@"userId": @"person", @"token": @"fixture", @"account": @"other"},
        @[]
    ];
    BloodCloudIdentity *identity = [BloodCloudIdentity new];
    for (id record in invalid) {
        store = [TestKeychain new];
        NSError *error = nil;
        assert(![identity save:record error:&error]);
        CheckError(error, errSecParam);
        assert(!store.readQuery && !store.updates && !store.adds && !store.deleteQuery);

        store.value = [NSJSONSerialization dataWithJSONObject:record options:0 error:NULL];
        assert(![identity session:&error]);
        CheckError(error, errSecDecode);
        assert(!store.updates && !store.adds && !store.deleteQuery);
    }
    for (id value in @[@"unexpected", [@"{" dataUsingEncoding:NSUTF8StringEncoding]]) {
        store.value = value;
        NSError *error = nil;
        assert(![identity session:&error]);
        CheckError(error, errSecDecode);
        assert(![identity session:NULL]);
    }
}

static void CheckFailures(void) {
    store = [TestKeychain new];
    BloodCloudIdentity *identity = [BloodCloudIdentity new];
    NSError *error = nil;
    store.readError = errSecInteractionNotAllowed;
    assert(![identity session:&error]);
    CheckError(error, errSecInteractionNotAllowed);

    store.addError = errSecNotAvailable;
    assert(![identity save:TestRecord() error:&error]);
    CheckError(error, errSecNotAvailable);
    assert(store.adds == 1 && store.updates == 1 && !store.value);

    store = [TestKeychain new];
    assert([identity save:TestRecord() error:NULL]);
    store.updateError = errSecAuthFailed;
    NSDictionary *next = @{@"userId": @"person-2", @"token": @"replacement"};
    assert(![identity save:next error:&error]);
    CheckError(error, errSecAuthFailed);
    assert(store.adds == 1 && !store.deleteQuery);

    store.deleteError = errSecInteractionNotAllowed;
    assert(![identity clear:&error]);
    CheckError(error, errSecInteractionNotAllowed);
    assert([[identity session:NULL] isEqual:TestRecord()]);
}

static void CheckDuplicate(void) {
    store = [TestKeychain new];
    store.concurrentInsert = [@"{}" dataUsingEncoding:NSUTF8StringEncoding];
    BloodCloudIdentity *identity = [BloodCloudIdentity new];
    NSError *error = nil;
    assert([identity save:TestRecord() error:&error] && !error);
    assert(store.updates == 2 && store.adds == 1 && !store.deleteQuery);
    assert([[identity session:NULL] isEqual:TestRecord()]);

    store = [TestKeychain new];
    store.addError = errSecDuplicateItem;
    assert(![identity save:TestRecord() error:&error]);
    CheckError(error, errSecItemNotFound);
    assert(store.updates == 2 && store.adds == 1 && !store.deleteQuery);
}

int main(void) {
    @autoreleasepool {
        CheckLifecycle();
        CheckInvalidRecords();
        CheckFailures();
        CheckDuplicate();
    }
    return 0;
}
