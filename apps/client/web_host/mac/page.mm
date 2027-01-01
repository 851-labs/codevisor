#import "page.h"
#import <CommonCrypto/CommonDigest.h>

static NSString *ProfileForMachine(NSString *machine) {
    NSData *utf8 = [machine dataUsingEncoding:NSUTF8StringEncoding];
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(utf8.bytes, (CC_LONG)utf8.length, digest);
    NSMutableString *profile = [NSMutableString stringWithCapacity:2 * sizeof digest];
    for (unsigned char byte : digest) [profile appendFormat:@"%02x", byte];
    return profile;
}

CVChromiumView *BloodBrowserPage(NSString *machine, NSString *address, NSString *proxyHost,
                                NSInteger port, BOOL tls, NSString *username, NSString *password) {
    return [[CVChromiumView alloc] initWithProfile:ProfileForMachine(machine)
                                       proxyHost:proxyHost
                                       proxyPort:port
                                        proxyTLS:tls
                                        username:username
                                        password:password
                                         address:address];
}

void BloodPageSnapshot(CVChromiumView *page, void (^reply)(NSData *)) {
    NSData *params = [@"{\"format\":\"png\",\"fromSurface\":true,\"optimizeForSpeed\":true}"
                      dataUsingEncoding:NSUTF8StringEncoding];
    [page sendProtocolMethod:@"Page.captureScreenshot" params:params sessionId:nil completion:^(NSData *bytes) {
        NSDictionary *message = [NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil];
        NSString *data = message[@"result"][@"data"];
        reply(data.length ? [[NSData alloc] initWithBase64EncodedString:data options:0] : nil);
    }];
}
