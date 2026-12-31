#import "plugin_bridge.h"
#import <CommonCrypto/CommonDigest.h>
#include <math.h>
#include <string.h>

static const NSUInteger launchLimit = 16384;
static const NSUInteger eventLimit = 16384;
static const NSUInteger queueLimit = 32;
static NSString *const panePrefix = @"/v1/plugins/panes/";
static NSString *const appPrefix = @"/v1/plugins/apps/";

static BOOL matches(NSString *text, NSString *pattern) {
    return text.length && [text rangeOfString:pattern options:NSRegularExpressionSearch].location != NSNotFound;
}

static BOOL opaque(NSString *text) {
    if ([text isEqual:@"."] || [text isEqual:@".."]) return NO;
    return matches(text, @"\\A[A-Za-z0-9_.-]+\\z");
}

static NSString *trimmed(NSString *value) {
    if (![value isKindOfClass:NSString.class] || value.length > eventLimit) return nil;
    return [value stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
}

static NSInteger port(NSURL *url) {
    if (url.port) return url.port.integerValue;
    return [url.scheme.lowercaseString isEqual:@"https"] ? 443 : 80;
}

static BOOL sameOrigin(NSURL *left, NSURL *right) {
    return [left.scheme.lowercaseString isEqual:right.scheme.lowercaseString] &&
        [left.host.lowercaseString isEqual:right.host.lowercaseString] && port(left) == port(right);
}

static BOOL sameDocument(NSURL *url, NSURL *expected) {
    if (!expected || url.user || url.password || !sameOrigin(url, expected)) return NO;
    NSURLComponents *parts = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
    NSURLComponents *target = [NSURLComponents componentsWithURL:expected resolvingAgainstBaseURL:NO];
    if (![parts.percentEncodedPath isEqual:target.percentEncodedPath]) return NO;
    if (!target.percentEncodedQuery) return !parts.percentEncodedQuery;
    return [parts.percentEncodedQuery isEqual:target.percentEncodedQuery];
}

static BOOL displayItems(NSArray<NSString *> *items) {
    NSMutableSet *keys = [NSMutableSet setWithArray:@[@"theme", @"displayMode", @"modes", @"platform", @"locale", @"maxHeight"]];
    for (NSString *item in items) {
        NSArray *pair = [item componentsSeparatedByString:@"="];
        if (pair.count != 2 || ![keys containsObject:pair.firstObject]) return NO;
        if (!matches(pair.lastObject, @"\\A(?:[a-zA-Z0-9_,-]|%2[Cc])+\\z")) return NO;
        [keys removeObject:pair.firstObject];
    }
    return YES;
}

static NSString *launchToken(NSString *text, NSString *view) {
    if (!matches(text, @"\\Ahttp://127\\.0\\.0\\.1:[1-9][0-9]{0,4}/")) return nil;
    NSURL *url = [NSURL URLWithString:text encodingInvalidCharacters:NO];
    if (!url.port || port(url) > 65535 || url.fragment || ![text isEqual:url.absoluteString]) return nil;
    NSURLComponents *parts = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
    NSMutableArray *items = [[parts.percentEncodedQuery componentsSeparatedByString:@"&"] mutableCopy];
    NSString *path = parts.percentEncodedPath;
    NSString *token;
    if (view.length) {
        if (!opaque(view) || ![path isEqual:[appPrefix stringByAppendingString:view]]) return nil;
        if (![items.firstObject hasPrefix:@"token="]) return nil;
        token = [items.firstObject substringFromIndex:6];
        [items removeObjectAtIndex:0];
    } else {
        if (![path hasPrefix:panePrefix] || ![path hasSuffix:@"/"] || path.length <= panePrefix.length + 1) return nil;
        token = [path substringWithRange:NSMakeRange(panePrefix.length, path.length - panePrefix.length - 1)];
    }
    if (!opaque(token) || !displayItems(items)) return nil;
    return token;
}

static NSUUID *pluginStore(NSString *plugin) {
    NSData *bytes = [plugin dataUsingEncoding:NSUTF8StringEncoding];
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(bytes.bytes, (CC_LONG)bytes.length, digest);
    return [[NSUUID alloc] initWithUUIDBytes:digest];
}

static NSString *json(NSDictionary *object) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:object options:0 error:NULL];
    return [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
}

static NSDictionary *variables(BOOL dark) {
    return @{
        @"--codevisor-font-family": @"-apple-system, BlinkMacSystemFont, 'Helvetica Neue', sans-serif",
        @"--codevisor-font-family-mono": @"ui-monospace, 'SF Mono', Menlo, monospace",
        @"--codevisor-bg": dark ? @"#1e1e1e" : @"#ffffff",
        @"--codevisor-bg-elevated": dark ? @"#2a2a2a" : @"#f5f5f5",
        @"--codevisor-fg": dark ? @"#f5f5f7" : @"#1d1d1f",
        @"--codevisor-fg-secondary": dark ? @"rgba(255, 255, 255, 0.55)" : @"rgba(0, 0, 0, 0.55)",
        @"--codevisor-fg-tertiary": dark ? @"rgba(255, 255, 255, 0.35)" : @"rgba(0, 0, 0, 0.35)",
        @"--codevisor-border": dark ? @"rgba(255, 255, 255, 0.2)" : @"rgba(0, 0, 0, 0.2)",
        @"--codevisor-separator": dark ? @"rgba(255, 255, 255, 0.14)" : @"rgba(0, 0, 0, 0.12)",
        @"--codevisor-accent": dark ? @"#0a84ff" : @"#007aff",
        @"--codevisor-status-ok": dark ? @"#34d399" : @"#047857",
        @"--codevisor-status-warn": dark ? @"#f59e0b" : @"#b45309",
        @"--codevisor-status-error": dark ? @"#fb7185" : @"#be123c",
        @"--codevisor-diff-added": dark ? @"#5ecc71" : @"#0dbe4e",
        @"--codevisor-diff-removed": dark ? @"#ff6762" : @"#ff2e3f",
        @"--codevisor-diff-added-bg": dark ? @"rgba(94, 204, 113, 0.16)" : @"rgba(13, 190, 78, 0.12)",
        @"--codevisor-diff-removed-bg": dark ? @"rgba(255, 103, 98, 0.16)" : @"rgba(255, 46, 63, 0.12)"
    };
}

static NSString *const bridgeScript =
    @"(function () {\n"
    @"  \"use strict\";\n"
    @"  if (window.codevisor) {\n"
    @"    return;\n"
    @"  }\n"
    @"  var state = window.__codevisorBridgeState || {};\n"
    @"  function post(type, value) {\n"
    @"    try {\n"
    @"      window.webkit.messageHandlers.codevisorBridge.postMessage({\n"
    @"        type: type,\n"
    @"        value: String(value == null ? \"\" : value)\n"
    @"      });\n"
    @"    } catch (error) {\n"
    @"    }\n"
    @"  }\n"
    @"  window.codevisor = Object.freeze({\n"
    @"    getContext: function () {\n"
    @"      var context = (window.__codevisorBridgeState || state).context || {};\n"
    @"      return {\n"
    @"        workspaceId: context.workspaceId || null,\n"
    @"        cwd: context.cwd || null,\n"
    @"        paneId: context.paneId || null,\n"
    @"        themeMode: context.themeMode || \"light\"\n"
    @"      };\n"
    @"    },\n"
    @"    openUrl: function (url) {\n"
    @"      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.codevisorBridge) {\n"
    @"        post(\"openUrl\", url);\n"
    @"      } else {\n"
    @"        var target = new URL(String(url), window.location.href);\n"
    @"        if (target.protocol === \"https:\" || target.protocol === \"http:\") window.open(target.href, \"_blank\", \"noopener\");\n"
    @"      }\n"
    @"    },\n"
    @"    setTitle: function (title) {\n"
    @"      document.title = String(title);\n"
    @"      post(\"setTitle\", title);\n"
    @"    }\n"
    @"  });\n"
    @"})();\n";

@implementation CodevisorPluginBridge {
    NSString *_token, *_session;
    NSMutableArray<NSData *> *_events;
    NSSet *_modes;
}

- (instancetype)initWithBytes:(const uint8_t *)raw length:(uint64_t)length {
    if (!(self = [super init])) return nil;
    if (!raw || !length || length > launchLimit) return nil;
    NSData *data = [NSData dataWithBytes:raw length:length];
    if (![[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] || memchr(raw, 0, length)) return nil;
    _launch = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
    if (![_launch isKindOfClass:NSDictionary.class]) return nil;
    for (NSString *key in @[@"url", @"plugin", @"workspace", @"cwd", @"pane"]) {
        if (![_launch[key] isKindOfClass:NSString.class]) return nil;
    }
    NSString *view = _launch[@"view"] ?: @"";
    if (![view isKindOfClass:NSString.class] || !trimmed(_launch[@"plugin"]).length || !trimmed(_launch[@"pane"]).length) return nil;
    _app = view.length != 0;
    _token = launchToken(_launch[@"url"], view);
    if (!_token) return nil;
    if (!_app) _storeID = pluginStore(_launch[@"plugin"]);
    _events = [NSMutableArray array];
    return self;
}

- (void)prepare:(BOOL)dark {
    [_events removeAllObjects];
    _mode = @"fullscreen";
    _modes = nil;
    _height = 320;
    _border = NO;
    _frameURL = nil;
    _session = nil;
    [self updateTheme:dark];
    NSURLComponents *parts = [NSURLComponents componentsWithString:_launch[@"url"]];
    if (_app) {
        NSString *locale = [NSLocale.currentLocale.localeIdentifier componentsSeparatedByString:@"@"].firstObject;
        locale = [locale stringByReplacingOccurrencesOfString:@"_" withString:@"-"];
        parts.queryItems = @[
            [NSURLQueryItem queryItemWithName:@"token" value:_token],
            [NSURLQueryItem queryItemWithName:@"theme" value:_theme],
            [NSURLQueryItem queryItemWithName:@"displayMode" value:_mode],
            [NSURLQueryItem queryItemWithName:@"modes" value:@"inline,fullscreen,pip"],
            [NSURLQueryItem queryItemWithName:@"platform" value:@"desktop"],
            [NSURLQueryItem queryItemWithName:@"locale" value:locale],
            [NSURLQueryItem queryItemWithName:@"maxHeight" value:@"720"]
        ];
    }
    _url = parts.URL;
}

- (void)updateTheme:(BOOL)dark {
    _theme = dark ? @"dark" : @"light";
    _themeArguments = @{@"theme": _theme, @"variables": variables(dark)};
}

- (NSString *)startScript {
    if (_app) return nil;
    NSDictionary *context = @{@"workspaceId": _launch[@"workspace"], @"cwd": _launch[@"cwd"],
        @"paneId": _launch[@"pane"], @"themeMode": _theme};
    NSString *state = json(@{@"context": context, @"themeVariables": _themeArguments[@"variables"]});
    NSString *targets = json(@{@"shell": _url.absoluteString, @"frame": _frameURL.absoluteString ?: @""});
    return [NSString stringWithFormat:
        @"(()=>{const target=%@;"
         "const current=location.href.split('#')[0];"
         "const expected=self===top?target.shell:target.frame;"
         "if(!expected||current!==new URL(expected).href||location.origin!==self.origin)return;"
         "const state=window.__codevisorBridgeState=%@;"
         "function apply(){const root=document.documentElement;if(!root)return;"
         "for(const [k,v] of Object.entries(state.themeVariables))root.style.setProperty(k,v);"
         "if(!root.style.backgroundColor)root.style.backgroundColor='var(--codevisor-bg)';}"
         "apply();document.addEventListener('DOMContentLoaded',apply);"
         "%@"
         "window.webkit.messageHandlers.codevisorBridge.postMessage({type:'ready',value:state.context.themeMode});"
         "})();", targets, state, bridgeScript];
}

- (BOOL)isShell:(NSURL *)url {
    return sameDocument(url, _url);
}

- (BOOL)isFrameCandidate:(NSURL *)url {
    return [url.scheme isEqual:@"http"] && [url.host isEqual:@"localhost"] && port(url) == port(_url) &&
        !url.user && !url.password && [url.path hasPrefix:_app ? appPrefix : panePrefix] && [url.path hasSuffix:@"/frame"];
}

- (BOOL)bindFrame:(NSURL *)url declared:(NSString *)source {
    if (![self isFrameCandidate:url] || ![source isKindOfClass:NSString.class]) return NO;
    if (!sameDocument(url, [NSURL URLWithString:source encodingInvalidCharacters:NO])) return NO;
    NSURLComponents *parts = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO];
    NSString *token;
    if (_app) {
        if (![parts.percentEncodedPath isEqual:[_url.path stringByAppendingString:@"/frame"]]) return NO;
        NSURLQueryItem *item = parts.queryItems.firstObject;
        if (![item.name isEqual:@"token"]) return NO;
        token = item.value;
    } else {
        NSString *path = parts.percentEncodedPath;
        if (![path hasPrefix:panePrefix] || ![path hasSuffix:@"/frame"] || path.length <= panePrefix.length + 6) return NO;
        token = [path substringWithRange:NSMakeRange(panePrefix.length, path.length - panePrefix.length - 6)];
    }
    if (!opaque(token)) return NO;
    _session = token;
    _frameURL = url;
    return YES;
}

- (BOOL)allows:(NSURL *)url main:(BOOL)main {
    if (!url || url.user || url.password) return NO;
    NSString *scheme = url.scheme.lowercaseString;
    if ([scheme isEqual:@"about"]) return !main || !_app;
    if (main) return [self isShell:url];
    if ([scheme isEqual:@"blob"] || [scheme isEqual:@"data"]) return YES;
    if (sameOrigin(url, _url)) return NO;
    return url.host.length && ([scheme isEqual:@"http"] || [scheme isEqual:@"https"]);
}

- (BOOL)replacesFrame:(NSURL *)current withURL:(NSURL *)next {
    return sameDocument(current, _frameURL) && !sameDocument(next, _frameURL);
}

- (BOOL)accepts:(NSString *)handler from:(NSURL *)url main:(BOOL)main {
    if ([handler isEqual:@"codevisorApp"]) return main && [self isShell:url];
    if (_app || ![handler isEqual:@"codevisorBridge"]) return NO;
    if (main) return [self isShell:url];
    return sameDocument(url, _frameURL);
}

- (BOOL)sensitive:(NSString *)text {
    NSString *decoded = text;
    for (NSUInteger pass = 0; pass < 5; ++pass) {
        if ([decoded containsString:_token] || (_session && [decoded containsString:_session])) return YES;
        if (matches(decoded, @"(?i)/+v1/+plugins/+(apps|panes)(?:/|$)|https?://[^/?#]*@")) return YES;
        if (matches(decoded, @"(?i)[?&#;](?:[\\w.-]*token|password|secret|authorization|api[_-]?key)=")) return YES;
        if ([decoded rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) return YES;
        if ([decoded containsString:@"\\"]) return YES;
        if (!matches(decoded, @"%[0-9A-Fa-f]{2}")) return NO;
        decoded = decoded.stringByRemovingPercentEncoding;
        if (!decoded) return YES;
    }
    return YES;
}

- (void)link:(NSString *)text {
    if (![text isKindOfClass:NSString.class] || !text.length || text.length > eventLimit) return;
    NSURL *url = [NSURL URLWithString:text encodingInvalidCharacters:NO];
    if (!url || url.user || url.password || [self sensitive:text]) return;
    NSString *scheme = url.scheme.lowercaseString;
    if ([scheme isEqual:@"mailto"]) {
        NSString *recipient = [NSURLComponents componentsWithURL:url resolvingAgainstBaseURL:NO].path;
        if (url.host || !recipient.length || [recipient hasPrefix:@"/"]) return;
    } else {
        if (![scheme isEqual:@"http"] && ![scheme isEqual:@"https"]) return;
        if (!url.host.length || port(url) < 1 || port(url) > 65535 || sameOrigin(url, _url)) return;
        if (matches(text, @"(?i)\\Ahttps?://[^/?#]*[%@]")) return;
    }
    [self enqueue:@"link" text:url.absoluteString];
}

- (void)enqueue:(NSString *)kind text:(NSString *)text {
    if (!text.length || _events.count >= queueLimit || ![text canBeConvertedToEncoding:NSUTF8StringEncoding]) return;
    NSData *data = [NSJSONSerialization dataWithJSONObject:@{@"kind": kind, @"text": text} options:0 error:NULL];
    if (data.length && data.length <= eventLimit) [_events addObject:data];
}

- (uint64_t)read:(uint8_t *)bytes capacity:(uint64_t)capacity {
    NSData *data = _events.firstObject;
    if (!bytes || !data || capacity < data.length) return 0;
    [data getBytes:bytes length:data.length];
    [_events removeObjectAtIndex:0];
    return data.length;
}

- (CodevisorPluginAction)receive:(NSDictionary *)body handler:(NSString *)handler activated:(BOOL)activated {
    if (![body isKindOfClass:NSDictionary.class]) return PluginIgnore;
    NSString *type = body[@"type"];
    if (!_app && [handler isEqual:@"codevisorBridge"]) {
        if ([type isEqual:@"setTitle"]) [self enqueue:@"title" text:trimmed(body[@"value"])];
        if ([type isEqual:@"openUrl"]) [self link:body[@"value"]];
        return PluginIgnore;
    }
    if (![handler isEqual:@"codevisorApp"]) return PluginIgnore;
    if ([type isEqual:@"frameFailed"]) return PluginFailure;
    if ([type isEqual:@"requestTeardown"]) return PluginClose;
    if ([type isEqual:@"openLink"]) [self link:body[@"url"]];
    if (!_app) return PluginIgnore;
    if ([type isEqual:@"message"] && activated && [body[@"viewId"] isEqual:_launch[@"view"]])
        [self enqueue:@"message" text:trimmed(body[@"text"])];
    if ([type isEqual:@"appModes"] && [body[@"modes"] isKindOfClass:NSArray.class])
        _modes = [NSSet setWithArray:body[@"modes"]];
    if ([type isEqual:@"displayMode"]) {
        NSString *mode = body[@"mode"];
        if (![mode isKindOfClass:NSString.class] || ![@[@"inline", @"fullscreen", @"pip"] containsObject:mode]) return PluginIgnore;
        if (!_modes || [_modes containsObject:mode] || [mode isEqual:@"fullscreen"]) _mode = mode;
        return PluginDisplay;
    }
    if ([type isEqual:@"size"]) {
        NSNumber *height = body[@"height"];
        if (![height isKindOfClass:NSNumber.class] || CFGetTypeID((__bridge CFTypeRef)height) == CFBooleanGetTypeID()) return PluginIgnore;
        if (!isfinite(height.doubleValue)) return PluginIgnore;
        _height = MIN(720, MAX(80, ceil(height.doubleValue)));
        return PluginLayout;
    }
    if ([type isEqual:@"prefersBorder"]) {
        NSNumber *value = body[@"value"];
        if (![value isKindOfClass:NSNumber.class] || CFGetTypeID((__bridge CFTypeRef)value) != CFBooleanGetTypeID()) return PluginIgnore;
        _border = value.boolValue;
        return PluginLayout;
    }
    return PluginIgnore;
}

@end
