#import <Foundation/Foundation.h>
#import <Security/Security.h>

static NSString *string(const uint8_t *bytes, uint64_t length) {
    return [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
}

static NSDictionary *query(NSString *service, NSString *account) {
    return @{
        (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
        (__bridge id)kSecAttrService: service,
        (__bridge id)kSecAttrAccount: account
    };
}

enum { Missing = -1, Unavailable = -2 };
int64_t cv_cloud_item_read(const uint8_t *scope, uint64_t n, const uint8_t *name, uint64_t m,
                           uint8_t *out, uint64_t capacity) {
    @autoreleasepool {
        NSString *service = string(scope, n);
        NSData *data;
        if (!m) {
            NSString *key = [@"cloud-roster-v1." stringByAppendingString:service];
            data = [NSUserDefaults.standardUserDefaults dataForKey:key];
            if (!data) return Missing;
        } else {
            NSMutableDictionary *q = [query(service, string(name, m)) mutableCopy];
            q[(__bridge id)kSecReturnData] = @YES;
            q[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
            CFTypeRef item = NULL;
            OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)q, &item);
            if (status == errSecItemNotFound) return Missing;
            if (status != errSecSuccess) return Unavailable;
            data = CFBridgingRelease(item);
            if (![data isKindOfClass:NSData.class]) return Unavailable;
        }
        if (data.length <= capacity) [data getBytes:out length:data.length];
        return data.length;
    }
}

int32_t cv_cloud_item_write(const uint8_t *scope, uint64_t n, const uint8_t *name, uint64_t m,
                            const uint8_t *bytes, uint64_t count, int32_t remove) {
    @autoreleasepool {
        NSString *service = string(scope, n);
        NSData *value = [NSData dataWithBytes:bytes length:count];
        if (!m) {
            NSString *key = [@"cloud-roster-v1." stringByAppendingString:service];
            NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
            if (remove) [defaults removeObjectForKey:key];
            else [defaults setObject:value forKey:key];
            return 0;
        }
        NSDictionary *q = query(service, string(name, m));
        CFDictionaryRef ref = (__bridge CFDictionaryRef)q;
        if (remove) {
            OSStatus status = SecItemDelete(ref);
            return status == errSecItemNotFound ? errSecSuccess : status;
        }
        NSDictionary *change = @{ (__bridge id)kSecValueData: value };
        OSStatus status = SecItemUpdate(ref, (__bridge CFDictionaryRef)change);
        if (status != errSecItemNotFound) return status;
        NSMutableDictionary *insert = [q mutableCopy];
        [insert addEntriesFromDictionary:change];
        insert[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly;
        status = SecItemAdd((__bridge CFDictionaryRef)insert, NULL);
        if (status == errSecDuplicateItem) return SecItemUpdate(ref, (__bridge CFDictionaryRef)change);
        return status;
    }
}
