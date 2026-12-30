#import "browser_address.h"
#include <arpa/inet.h>

static const NSUInteger addressLimit = 16384;

static BOOL matches(NSString *text, NSString *pattern) {
    return [text rangeOfString:pattern options:NSRegularExpressionSearch].location != NSNotFound;
}

static NSString *beforeDelimiter(NSString *text, NSCharacterSet *delimiters) {
    NSUInteger end = [text rangeOfCharacterFromSet:delimiters].location;
    return end == NSNotFound ? text : [text substringToIndex:end];
}

static NSURL *searchURL(NSString *text) {
    NSURLComponents *search = [NSURLComponents componentsWithString:@"https://www.google.com/search"];
    search.queryItems = @[[NSURLQueryItem queryItemWithName:@"q" value:text]];
    search.percentEncodedQuery = [search.percentEncodedQuery stringByReplacingOccurrencesOfString:@"+" withString:@"%2B"];
    return search.URL;
}

static BOOL looksLikeAddress(NSString *word) {
    NSString *target = beforeDelimiter(word, [NSCharacterSet characterSetWithCharactersInString:@"?#"]);
    if ([target.lowercaseString isEqual:@"localhost"]) return YES;
    NSCharacterSet *markers = [NSCharacterSet characterSetWithCharactersInString:@".。．｡:/@[]"];
    return [target rangeOfCharacterFromSet:markers].location != NSNotFound;
}

static BOOL validDomain(NSString *host) {
    if ([host hasSuffix:@"."]) host = [host substringToIndex:host.length - 1];
    if (!host.length || host.length > 253) return NO;
    for (NSString *label in [host componentsSeparatedByString:@"."]) {
        if (!label.length || label.length > 63 || [label hasPrefix:@"-"] || [label hasSuffix:@"-"]) return NO;
    }
    return !matches(host, @"[^a-zA-Z0-9.-]");
}

static NSString *canonicalHost(NSString *host) {
    NSString *name = [host.lowercaseString stringByReplacingOccurrencesOfString:@"codevisor.localhost"
        withString:@"proxy.localhost"];
    if ([name isEqual:@"proxy.localhost"]) return @"localhost";
    if ([name isEqual:@"ipv6.proxy.localhost"]) return @"[::1]";

    NSString *prefix = @"ipv4-";
    NSString *suffix = @".proxy.localhost";
    if (![name hasPrefix:@"ipv4-127-"] || ![name hasSuffix:suffix]) return host;
    NSRange octets = NSMakeRange(prefix.length, name.length - prefix.length - suffix.length);
    NSString *address = [[name substringWithRange:octets] stringByReplacingOccurrencesOfString:@"-" withString:@"."];
    return matches(address, @"^[0-9.]+$") ? address : nil;
}

static BOOL validHost(NSString *host, BOOL *local) {
    NSString *name = host.lowercaseString;
    if ([name hasPrefix:@"["] && [name hasSuffix:@"]"]) {
        NSString *literal = [name substringWithRange:NSMakeRange(1, name.length - 2)];
        struct in6_addr ipv6;
        if (inet_pton(AF_INET6, literal.UTF8String, &ipv6) != 1) return NO;
        *local = IN6_IS_ADDR_LOOPBACK(&ipv6);
        return YES;
    }

    if (!validDomain(name)) return NO;
    if (matches(name, @"^[0-9.]+$")) {
        struct in_addr ipv4;
        if (inet_pton(AF_INET, name.UTF8String, &ipv4) != 1) return NO;
        *local = [name hasPrefix:@"127."];
        return YES;
    }

    if ([name hasSuffix:@"."]) name = [name substringToIndex:name.length - 1];
    *local = [name isEqual:@"localhost"] || [name hasSuffix:@".localhost"];
    return YES;
}

static BOOL validAuthority(NSString *authority, NSNumber *port) {
    if (!authority.length || [authority containsString:@"@"] || [authority containsString:@"%"]) return NO;
    if ([authority hasSuffix:@"]"]) return !port;
    if (![authority containsString:@":"]) return !port;
    return matches(authority, @":[0-9]+$") && port.integerValue >= 1 && port.integerValue <= 65535;
}

static BOOL malformedScheme(NSString *text) {
    if (matches(text, @"^[^/?#]+://")) return YES;
    return matches(text, @"(?i)^(https?|file|javascript|data|about|mailto|tel|sms|ftp|blob|wss?)[:/]");
}

static BOOL siteSearch(NSString *word) {
    NSString *prefix = @"site:";
    if (![word.lowercaseString hasPrefix:prefix]) return NO;
    NSString *domain = [word substringFromIndex:prefix.length];
    if (![domain containsString:@"."] || matches(domain, @"[:/@%?#]")) return NO;
    NSString *candidate = [@"https://" stringByAppendingString:domain];
    NSURLComponents *site = [NSURLComponents componentsWithString:candidate encodingInvalidCharacters:YES];
    BOOL local = NO;
    return validHost(site.encodedHost, &local);
}

static NSURL *navigationURL(NSString *text) {
    NSRange scheme = [text rangeOfString:@"(?i)^https?://" options:NSRegularExpressionSearch];
    BOOL hasScheme = scheme.location != NSNotFound;
    if (!hasScheme && malformedScheme(text)) return nil;
    NSString *body = hasScheme ? [text substringFromIndex:NSMaxRange(scheme)] : text;
    NSString *authority = beforeDelimiter(body, [NSCharacterSet characterSetWithCharactersInString:@"/?#"]);
    NSCharacterSet *invalid = [NSCharacterSet characterSetWithCharactersInString:@"<>\"^`{|}"];
    if ([body rangeOfCharacterFromSet:invalid].location != NSNotFound) return nil;
    if (matches(body, @"%(?![0-9a-fA-F]{2})|#.*#")) return nil;

    NSString *candidate = hasScheme ? text : [@"https://" stringByAppendingString:text];
    BOOL unicode = ![candidate canBeConvertedToEncoding:NSASCIIStringEncoding];
    NSURLComponents *parts = [NSURLComponents componentsWithString:candidate encodingInvalidCharacters:unicode];
    if (!parts.host.length || parts.user || parts.password || !validAuthority(authority, parts.port)) return nil;

    NSString *host = canonicalHost(parts.encodedHost);
    BOOL local = NO;
    if (!host || !validHost(host, &local)) return nil;
    if (![host isEqual:parts.encodedHost]) parts.host = host;
    if (!hasScheme && (local || parts.port)) parts.scheme = @"http";
    return parts.URL;
}

NSURL *CodevisorTypedAddress(NSString *raw) {
    if (![raw isKindOfClass:NSString.class] || raw.length > addressLimit || [raw containsString:@"\\"]) return nil;
    if (![raw canBeConvertedToEncoding:NSUTF8StringEncoding]) return nil;
    if ([raw rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) return nil;
    if ([raw rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location != NSNotFound) return nil;

    NSString *text = [raw stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
    if (!text.length || [text hasPrefix:@"~"] || [text hasPrefix:@"/"]) return nil;
    if (matches(text, @"^[^\\s/?#]+\\s+[:/@.]")) return nil;

    NSString *word = beforeDelimiter(text, NSCharacterSet.whitespaceCharacterSet);
    NSURL *url;
    if (looksLikeAddress(word) && !siteSearch(word)) {
        if (word.length != text.length) return nil;
        url = navigationURL(text);
    } else {
        if ([text containsString:@"@"] || matches(word, @"(?i)%(40|3a|2f|5c)")) return nil;
        url = searchURL(text);
    }
    return url.absoluteString.length <= addressLimit ? url : nil;
}

BOOL CodevisorWebAddress(NSURL *url) {
    return ([url.scheme.lowercaseString isEqual:@"https"] || [url.scheme.lowercaseString isEqual:@"http"]) &&
        url.host.length && !url.user && !url.password && url.absoluteString.length <= 16384;
}

NSURL *CodevisorBrowserURL(NSString *address, BOOL home) {
    NSString *text = [address stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (!text.length || text.length > 16384 || [text containsString:@"\\"] ||
        [text rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) return nil;
    if (!home && ![text containsString:@"://"]) text = [@"https://" stringByAppendingString:text];
    NSURL *url = [NSURL URLWithString:text];
    if (!CodevisorWebAddress(url)) return nil;
    if (home && (url.query || url.fragment || (url.path.length && ![url.path isEqual:@"/"]))) return nil;
    return url;
}

NSURL *CodevisorBrowserLink(NSString *origin, NSString *link) {
    if (![origin isKindOfClass:NSString.class] || ![link isKindOfClass:NSString.class] ||
        !CodevisorBrowserURL(origin, YES) || [origin hasSuffix:@"/"] ||
        ![link hasPrefix:[origin stringByAppendingString:@"/"]] || link.length > 8192) return nil;
    NSURL *url = CodevisorBrowserURL(link, NO);
    return [url.absoluteString isEqualToString:link] ? url : nil;
}
