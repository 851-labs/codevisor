#import "Browser.h"

static NSDictionary *CVBCookie(NSHTTPCookie *cookie) {
    NSMutableDictionary *data = [@{
        @"domain": cookie.domain,
        @"name": cookie.name,
        @"path": cookie.path,
        @"value": cookie.value,
        @"secure": @(cookie.secure),
        @"httpOnly": @(cookie.HTTPOnly),
        @"sameSite": cookie.sameSitePolicy.lowercaseString ?: @"unspecified",
    } mutableCopy];
    if (!cookie.sessionOnly && cookie.expiresDate) data[@"expires"] = @(cookie.expiresDate.timeIntervalSince1970);
    return data;
}

static NSHTTPCookie *CVBNativeCookie(NSDictionary *data) {
    NSMutableDictionary *properties = [@{
        NSHTTPCookieName: data[@"name"],
        NSHTTPCookieValue: data[@"value"],
        NSHTTPCookiePath: data[@"path"],
        NSHTTPCookieDomain: data[@"domain"],
    } mutableCopy];
    if ([data[@"secure"] boolValue]) properties[NSHTTPCookieSecure] = @"TRUE";
    if ([data[@"httpOnly"] boolValue]) properties[@"HttpOnly"] = @"TRUE";
    if (![data[@"sameSite"] isEqualToString:@"unspecified"]) {
        properties[NSHTTPCookieSameSitePolicy] = [data[@"sameSite"] capitalizedString];
    }
    if (data[@"expires"]) {
        properties[NSHTTPCookieExpires] = [NSDate dateWithTimeIntervalSince1970:[data[@"expires"] doubleValue]];
    }
    return [NSHTTPCookie cookieWithProperties:properties];
}

void cvb_read_cookies(void *handle, void *context, CVBReply reply) {
    WKHTTPCookieStore *store = CVBGet(handle).web.configuration.websiteDataStore.httpCookieStore;
    [store getAllCookies:^(NSArray<NSHTTPCookie *> *cookies) {
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
            @autoreleasepool {
                NSMutableArray *values = [NSMutableArray arrayWithCapacity:cookies.count];
                for (NSHTTPCookie *cookie in cookies) {
                    if (!cookie.properties[@"Partitioned"]) [values addObject:CVBCookie(cookie)];
                }
                NSData *data = [NSJSONSerialization dataWithJSONObject:values options:0 error:nil];
                NSString *text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
                reply(context, text.UTF8String);
            }
        });
    }];
}

void cvb_apply_cookies(void *handle, const char *json, void *context, CVBReply reply) {
    WKHTTPCookieStore *store = CVBGet(handle).web.configuration.websiteDataStore.httpCookieStore;
    NSData *data = [NSData dataWithBytes:json length:strlen(json)];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        @autoreleasepool {
            NSArray *changes = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
            if (!changes) { reply(context, NULL); return; }
            NSMutableArray *remove = [NSMutableArray array];
            NSMutableArray *set = [NSMutableArray array];
            for (NSDictionary *change in changes) {
                for (NSString *key in @[@"previous", @"cookie"]) {
                    if (change[key] == NSNull.null) continue;
                    NSHTTPCookie *cookie = CVBNativeCookie(change[key]);
                    if (!cookie) continue;
                    if ([key isEqualToString:@"previous"]) [remove addObject:cookie];
                    else [set addObject:cookie];
                }
            }
            dispatch_async(dispatch_get_main_queue(), ^{
                dispatch_group_t group = dispatch_group_create();
                for (NSHTTPCookie *cookie in remove) {
                    dispatch_group_enter(group);
                    [store deleteCookie:cookie completionHandler:^{ dispatch_group_leave(group); }];
                }
                dispatch_group_notify(group, dispatch_get_main_queue(), ^{
                    for (NSHTTPCookie *cookie in set) {
                        dispatch_group_enter(group);
                        [store setCookie:cookie completionHandler:^{ dispatch_group_leave(group); }];
                    }
                    dispatch_group_notify(group, dispatch_get_main_queue(), ^{ reply(context, "true"); });
                });
            });
        }
    });
}
