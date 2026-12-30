#import <Foundation/Foundation.h>
#include <assert.h>

NSURL *CodevisorTypedAddress(NSString *raw);

static void CheckAddress(NSString *input, NSString *expected) {
    NSURL *url = CodevisorTypedAddress(input);
    assert([url.absoluteString isEqual:expected]);
    assert(!url.user && !url.password);
}

static void CheckLocalAddresses(void) {
    CheckAddress(@"localhost", @"http://localhost");
    CheckAddress(@"localhost:3000", @"http://localhost:3000");
    CheckAddress(@" localhost:3000/app?x=1 ", @"http://localhost:3000/app?x=1");
    CheckAddress(@"localhost?x=1#top", @"http://localhost?x=1#top");
    CheckAddress(@"app.localhost/docs", @"http://app.localhost/docs");
    CheckAddress(@"127.0.0.1:8080", @"http://127.0.0.1:8080");
    CheckAddress(@"127.0.0.2:3001/api", @"http://127.0.0.2:3001/api");
    CheckAddress(@"127.42.0.9", @"http://127.42.0.9");
    CheckAddress(@"[::1]:3000", @"http://[::1]:3000");
    CheckAddress(@"[::1]/docs", @"http://[::1]/docs");
    CheckAddress(@"https://localhost:8443", @"https://localhost:8443");
    CheckAddress(@"http://proxy.localhost:3000/a", @"http://localhost:3000/a");
    CheckAddress(@"http://ipv4-127-0-0-2.proxy.localhost:3001", @"http://127.0.0.2:3001");
    CheckAddress(@"http://ipv6.proxy.localhost:3001", @"http://[::1]:3001");
    CheckAddress(@"codevisor.localhost:8080/a?q=b#c", @"http://localhost:8080/a?q=b#c");
}

static void CheckWebAddresses(void) {
    CheckAddress(@"example.com", @"https://example.com");
    CheckAddress(@"example.com/search?q=cat#results", @"https://example.com/search?q=cat#results");
    CheckAddress(@"http://example.com/path", @"http://example.com/path");
    CheckAddress(@"https://intranet", @"https://intranet");
    CheckAddress(@"intranet/docs", @"https://intranet/docs");
    CheckAddress(@"devbox:3000/path", @"http://devbox:3000/path");
    CheckAddress(@"devbox:3000//docs", @"http://devbox:3000//docs");
    CheckAddress(@"192.168.1.10:8080", @"http://192.168.1.10:8080");
    CheckAddress(@"example.org:65535?q=one+two", @"http://example.org:65535?q=one+two");
    CheckAddress(@"example.org:1/#ok", @"http://example.org:1/#ok");
    CheckAddress(@"localhost.example.org", @"https://localhost.example.org");
    CheckAddress(@"127.example.org", @"https://127.example.org");
    CheckAddress(@"[2001:db8::1]/", @"https://[2001:db8::1]/");
    CheckAddress(@"example.org/@name/a%20b?to=a@b", @"https://example.org/@name/a%20b?to=a@b");
    CheckAddress(@"bücher.example/café", @"https://xn--bcher-kva.example/caf%C3%A9");
}

static void CheckSearches(void) {
    for (NSString *input in @[@"cats", @"bananas", @"  not an address  ", @"swift webkit browser",
            @"C++ & Swift #examples", @"café 🐈", @"site:emojis.com cats", @"site:emojis.com",
            @"site:bücher.example", @"how to use https://example.com", @"你好 世界", @"100% + a=b & c#d"]) {
        NSURL *url = CodevisorTypedAddress(input);
        assert(url);
        NSURLComponents *parts = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
        assert([parts.scheme isEqual:@"https"]);
        assert([parts.host isEqual:@"www.google.com"]);
        assert([parts.path isEqual:@"/search"]);
        assert(!parts.fragment && !parts.port && !parts.user && !parts.password);
        assert(parts.queryItems.count == 1);
        assert([parts.queryItems.firstObject.name isEqual:@"q"]);
        NSString *query = [input stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
        assert([parts.queryItems.firstObject.value isEqual:query]);
        assert(![parts.percentEncodedQuery containsString:@"+"]);
    }
    CheckAddress(@"C++", @"https://www.google.com/search?q=C%2B%2B");
}

static void CheckRejectedAddresses(void) {
    for (NSString *input in @[@"", @" ", @" \n ", @"file:///etc/passwd", @"file:/tmp/a", @"javascript://alert(1)",
            @"javascript:alert(1)", @"JavaScript:123", @"data:text/html,hello world", @"mailto:user@example.test",
            @"custom://example.com", @"custom:value", @"about:blank", @"ftp://example.org", @"https:", @"http://",
            @"https:/example.com", @"https//example.com", @"https ://example.com", @"https:example.com",
            @"https:///missing", @"//example.com", @"http://bad host", @"example.com/path with spaces",
            @"https://user:password@example.com", @"http://@example.com", @"user@example.com", @"name:pw@devbox",
            @"name:p w@example.com", @"localhost:0", @"http://localhost:0", @"http://localhost:65536",
            @"devbox:65536", @"example.com:", @"https://example.com:", @"example.com:abc", @"devbox:12x",
            @"localhost:-1", @"localhost:+80", @"localhost:9999999999999999999999999999",
            @"[::1", @"[invalid]", @"[::1]:bad", @"127.0.0.999", @"example..com", @"https://bad%20host",
            @"ipv4-127-0-0-256.proxy.localhost", @"example.org/%GG", @"https://example.org/%",
            @"https://example.org/<tag>", @"bücher.example/<tag>", @"example.com/#a#b", @"  not an address\n",
            @"site:127.0.0.999", @"site:user@example.com", @"site://example.org", @"devbox::80",
            @"/tmp/private.txt", @"/Users/name/My Files", @"~/private", @"./private", @"../private",
            @"C:\\Users\\name", @"https://example.org\\path", @"two\nlines", @"\tsearch", @"search\r",
            @"a\0b", @"a\u2028b", @"a\177b", @"user%40host", @"site:bad..host"]) {
        assert(!CodevisorTypedAddress(input));
    }
    NSString *longText = [@"a" stringByPaddingToLength:16385 withString:@"a" startingAtIndex:0];
    assert(!CodevisorTypedAddress(longText));
    NSString *expanded = [@"猫" stringByPaddingToLength:2000 withString:@"猫" startingAtIndex:0];
    assert(!CodevisorTypedAddress(expanded));
}

int main(void) {
    @autoreleasepool {
        CheckLocalAddresses();
        CheckWebAddresses();
        CheckSearches();
        CheckRejectedAddresses();
    }
    return 0;
}
