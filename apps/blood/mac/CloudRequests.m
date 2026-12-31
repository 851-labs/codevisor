#import "CloudRequests.h"
#import "CloudAgent.h"
#import "CloudDevice.h"
#import <dispatch/dispatch.h>

enum {
    MaxRequestBytes = 256 * 1024,
    MaxResponseBytes = 1024 * 1024,
    MaxTokenLength = 8192,
    MaxErrorCodeLength = 128,
    MaxJSONDepth = 32,
    RequestTimeout = 15,
    ResourceTimeout = 20
};

typedef enum {
    CloudGet, CloudPost, CloudExchange, CloudEmptyPost, CloudDevicePatch, CloudAgentDelete, CloudSandboxPut
} CloudPayload;
typedef enum { CloudAnonymous, CloudBearer, CloudIssuesToken } CloudAuth;

typedef struct {
    __unsafe_unretained NSString *operation;
    __unsafe_unretained NSString *path;
    CloudPayload payload;
    CloudAuth auth;
} CloudRoute;

static const CloudRoute Routes[] = {
    {@"discover", @"/.well-known/codevisor", CloudGet, CloudAnonymous},
    {@"signIn", @"/api/auth/sign-in/email", CloudPost, CloudIssuesToken},
    {@"signUp", @"/api/auth/sign-up/email", CloudPost, CloudAnonymous},
    {@"verify", @"/api/auth/email-otp/verify-email", CloudPost, CloudIssuesToken},
    {@"resendVerification", @"/api/auth/email-otp/send-verification-otp", CloudPost, CloudAnonymous},
    {@"requestPasswordReset", @"/api/auth/email-otp/request-password-reset", CloudPost, CloudAnonymous},
    {@"resetPassword", @"/api/auth/email-otp/reset-password", CloudPost, CloudAnonymous},
    {@"browserToken", @"/api/auth/one-time-token/verify", CloudExchange, CloudIssuesToken},
    {@"generateLink", @"/api/auth/one-time-token/generate", CloudGet, CloudBearer},
    {@"session", @"/api/auth/get-session", CloudGet, CloudBearer},
    {@"accounts", @"/api/auth/list-accounts", CloudGet, CloudBearer},
    {@"machines", @"/api/machines", CloudGet, CloudBearer},
    {@"relayTicket", @"/api/realtime/tickets", CloudEmptyPost, CloudBearer},
    {@"updateMachine", @"/api/machines/", CloudDevicePatch, CloudBearer},
    {@"connectedAgents", @"/api/connected-agents", CloudGet, CloudBearer},
    {@"disconnectAgent", @"/api/connected-agents/", CloudAgentDelete, CloudBearer},
    {@"sandboxConsent", @"/api/sandbox-consent", CloudGet, CloudBearer},
    {@"enableSandboxes", @"/api/sandbox-consent", CloudSandboxPut, CloudBearer},
    {@"preferences", @"/api/plugins/preferences", CloudGet, CloudBearer},
    {@"consent", @"/api/plugins/consent", CloudPost, CloudBearer},
    {@"signOut", @"/api/auth/sign-out", CloudEmptyPost, CloudBearer},
    {@"deleteAccount", @"/api/auth/delete-user", CloudEmptyPost, CloudBearer}
};

typedef void (^CloudReply)(NSInteger, id _Nullable, NSString *_Nullable);
typedef NSURLSession *(^CloudSessionFactory)(NSURLSessionConfiguration *, id<NSURLSessionDataDelegate>);

@interface BloodCloudTransfer : NSObject <NSURLSessionDataDelegate>
- (instancetype)initWithRoute:(const CloudRoute *)route url:(NSURL *)url completion:(CloudReply)completion;
@end

static const CloudRoute *RouteForOperation(NSString *operation) {
    if (![operation isKindOfClass:NSString.class]) return NULL;
    for (NSUInteger i = 0; i < sizeof(Routes) / sizeof(Routes[0]); i++) {
        if ([Routes[i].operation isEqualToString:operation]) return &Routes[i];
    }
    return NULL;
}

static BOOL ValidToken(NSString *token) {
    if (![token isKindOfClass:NSString.class] || !token.length || token.length > MaxTokenLength) return NO;
    NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:
        @"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~+/"];
    NSUInteger end = token.length;
    while (end && [token characterAtIndex:end - 1] == '=') end--;
    if (!end) return NO;
    NSRange invalid = [token rangeOfCharacterFromSet:allowed.invertedSet options:0 range:NSMakeRange(0, end)];
    return invalid.location == NSNotFound;
}

static BOOL FitsRequest(id value, NSUInteger depth, NSUInteger *remaining) {
    if (depth > MaxJSONDepth || !*remaining) return NO;
    (*remaining)--;
    if ([value isKindOfClass:NSString.class]) {
        NSUInteger length = [value length];
        if (length > *remaining) return NO;
        *remaining -= length;
    } else if ([value isKindOfClass:NSDictionary.class]) {
        for (id key in value) {
            if (![key isKindOfClass:NSString.class] || !FitsRequest(key, depth + 1, remaining)) return NO;
            if (!FitsRequest(value[key], depth + 1, remaining)) return NO;
        }
    } else if ([value isKindOfClass:NSArray.class]) {
        for (id item in value) {
            if (!FitsRequest(item, depth + 1, remaining)) return NO;
        }
    }
    return YES;
}

static NSData *EncodedBody(CloudPayload payload, NSDictionary *body) {
    if (body && ![body isKindOfClass:NSDictionary.class]) return nil;
    if (payload == CloudEmptyPost) {
        if (body.count) return nil;
        body = @{};
    } else if (payload == CloudSandboxPut) {
        NSNumber *version = body[@"statementVersion"];
        if (body.count != 1 || ![version isKindOfClass:NSNumber.class] ||
            CFGetTypeID((__bridge CFTypeRef)version) != CFNumberGetTypeID() ||
            CFNumberIsFloatType((__bridge CFNumberRef)version) || ![version isEqualToNumber:@1]) return nil;
    } else if (payload == CloudExchange) {
        if (body.count != 1 || !ValidToken(body[@"token"])) return nil;
    } else if (!body.count || body[@"token"]) {
        return nil;
    }

    NSUInteger remaining = MaxRequestBytes;
    if (!FitsRequest(body, 0, &remaining) || ![NSJSONSerialization isValidJSONObject:body]) return nil;
    NSData *data = [NSJSONSerialization dataWithJSONObject:body options:0 error:NULL];
    if (data.length > MaxRequestBytes) return nil;
    return data;
}

static NSURLRequest *CloudRequest(const CloudRoute *route, NSDictionary *body, NSString *token) {
    if (!route) return nil;
    if (route->auth == CloudBearer) {
        if (!ValidToken(token)) return nil;
    } else if (token) {
        return nil;
    }

    BOOL discovery = [route->operation isEqual:@"discover"];
    NSString *origin = discovery ? @"https://cloud.codevisor.dev" : @"https://api.codevisor.dev";
    NSString *path = route->path;
    if (route->payload == CloudDevicePatch) {
        if (![body isKindOfClass:NSDictionary.class] || body.count != 2 ||
            !BloodDeviceID(body[@"deviceId"]) || !BloodMachinePatch(body[@"changes"])) return nil;
        path = [path stringByAppendingString:body[@"deviceId"]];
        body = body[@"changes"];
    } else if (route->payload == CloudAgentDelete) {
        if (![body isKindOfClass:NSDictionary.class] || body.count != 1 || !BloodAgentID(body[@"clientId"]))
            return nil;
        NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:
            @"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"];
        NSString *component = [body[@"clientId"] stringByAddingPercentEncodingWithAllowedCharacters:allowed];
        if (!component.length) return nil;
        path = [path stringByAppendingString:component];
    }
    NSURL *url = [NSURL URLWithString:[origin stringByAppendingString:path]];
    if (![url.scheme isEqual:@"https"] || url.user || url.password) return nil;

    NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url
        cachePolicy:NSURLRequestReloadIgnoringLocalCacheData timeoutInterval:RequestTimeout];
    request.HTTPShouldHandleCookies = NO;
    [request setValue:@"application/json" forHTTPHeaderField:@"Accept"];
    [request setValue:@"no-store" forHTTPHeaderField:@"Cache-Control"];
    if (token) [request setValue:[@"Bearer " stringByAppendingString:token] forHTTPHeaderField:@"Authorization"];

    if (route->payload == CloudGet) {
        if (body) return nil;
        request.HTTPMethod = @"GET";
    } else if (route->payload == CloudAgentDelete) {
        request.HTTPMethod = @"DELETE";
    } else {
        NSData *data = EncodedBody(route->payload, body);
        if (!data) return nil;
        if (route->payload == CloudDevicePatch) request.HTTPMethod = @"PATCH";
        else if (route->payload == CloudSandboxPut) request.HTTPMethod = @"PUT";
        else request.HTTPMethod = @"POST";
        request.HTTPBody = data;
        [request setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
    }
    return request;
}

static NSURLSessionConfiguration *CloudConfiguration(void) {
    NSURLSessionConfiguration *configuration = NSURLSessionConfiguration.ephemeralSessionConfiguration;
    configuration.HTTPShouldSetCookies = NO;
    configuration.HTTPCookieAcceptPolicy = NSHTTPCookieAcceptPolicyNever;
    configuration.HTTPCookieStorage = nil;
    configuration.URLCredentialStorage = nil;
    configuration.URLCache = nil;
    configuration.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
    configuration.timeoutIntervalForRequest = RequestTimeout;
    configuration.timeoutIntervalForResource = ResourceTimeout;
    return configuration;
}

@implementation BloodCloudRequests {
    CloudSessionFactory _makeSession;
    dispatch_queue_t _replies;
}

- (instancetype)initWithSessionFactory:(CloudSessionFactory)factory {
    self = [super init];
    if (!self) return nil;
    _makeSession = [factory copy];
    _replies = dispatch_queue_create("dev.codevisor.blood.cloud-replies", DISPATCH_QUEUE_SERIAL);
    return self;
}

- (instancetype)init {
    return [self initWithSessionFactory:^NSURLSession *(NSURLSessionConfiguration *configuration,
                                                       id<NSURLSessionDataDelegate> delegate) {
        return [NSURLSession sessionWithConfiguration:configuration delegate:delegate delegateQueue:nil];
    }];
}

- (void)send:(NSString *)operation
     payload:(NSDictionary *)body
       token:(NSString *)token
  completion:(CloudReply)completion {
    if (!completion) return;
    dispatch_queue_t queue = _replies;
    CloudReply reply = ^(NSInteger status, id json, NSString *issued) {
        dispatch_async(queue, ^{ completion(status, json, issued); });
    };
    const CloudRoute *route = RouteForOperation(operation);
    NSURLRequest *request = CloudRequest(route, body, token);
    if (!request) {
        reply(0, nil, nil);
        return;
    }

    BloodCloudTransfer *transfer = [[BloodCloudTransfer alloc] initWithRoute:route url:request.URL completion:reply];
    NSURLSession *session = _makeSession(CloudConfiguration(), transfer);
    [[session dataTaskWithRequest:request] resume];
    [session finishTasksAndInvalidate];
}

@end

static BOOL AcceptResponse(NSHTTPURLResponse *response, NSURL *expected) {
    if (![response isKindOfClass:NSHTTPURLResponse.class]) return NO;
    NSURL *url = response.URL;
    if (url.user || url.password || ![url.absoluteString isEqualToString:expected.absoluteString]) return NO;
    NSInteger status = response.statusCode;
    BOOL redirect = status >= 300 && status < 400;
    if (status < 200 || status >= 600 || redirect) return NO;
    if (response.expectedContentLength > MaxResponseBytes) return NO;
    return [response valueForHTTPHeaderField:@"Content-Length"].longLongValue <= MaxResponseBytes;
}

static NSDictionary *ErrorCode(id json) {
    if (![json isKindOfClass:NSDictionary.class]) return nil;
    NSString *code = json[@"code"];
    if (![code isKindOfClass:NSString.class] || !code.length || code.length > MaxErrorCodeLength) return nil;
    NSCharacterSet *allowed = [NSCharacterSet characterSetWithCharactersInString:
        @"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_"];
    if ([code rangeOfCharacterFromSet:allowed.invertedSet].location != NSNotFound) return nil;
    return @{@"code": code};
}

static BOOL CredentialKey(NSString *key) {
    NSString *name = key.lowercaseString;
    if ([name hasSuffix:@"token"] || [name isEqual:@"password"]) return YES;
    return [name isEqual:@"authorization"] || [name isEqual:@"cookie"] || [name isEqual:@"set-cookie"];
}

static BOOL RemoveCredentials(id json, NSUInteger depth) {
    if (depth > MaxJSONDepth) return NO;
    if ([json isKindOfClass:NSDictionary.class]) {
        NSMutableDictionary *fields = json;
        for (NSString *key in fields.allKeys) {
            if (CredentialKey(key)) [fields removeObjectForKey:key];
            else if (!RemoveCredentials(fields[key], depth + 1)) return NO;
        }
    } else if ([json isKindOfClass:NSArray.class]) {
        for (id item in json) {
            if (!RemoveCredentials(item, depth + 1)) return NO;
        }
    }
    return YES;
}

static BOOL ValidReply(const CloudRoute *route, id json, NSUInteger length) {
    if (!length) return route->payload != CloudGet && route->payload != CloudSandboxPut;
    if (json == NSNull.null) return [route->operation isEqual:@"session"];
    if ([route->operation isEqual:@"accounts"]) return [json isKindOfClass:NSArray.class];
    return [json isKindOfClass:NSDictionary.class];
}

static void ReadReply(const CloudRoute *route, NSHTTPURLResponse *response, NSData *data, CloudReply reply) {
    NSInteger status = response.statusCode;
    NSJSONReadingOptions options = NSJSONReadingFragmentsAllowed | NSJSONReadingMutableContainers;
    id json = nil;
    if (data.length) json = [NSJSONSerialization JSONObjectWithData:data options:options error:NULL];
    if (status >= 400) {
        reply(status, ErrorCode(json), nil);
        return;
    }
    if (route->payload == CloudAgentDelete) {
        reply(status == 204 && !data.length ? 204 : 0, nil, nil);
        return;
    }
    if (!ValidReply(route, json, data.length)) {
        reply(0, nil, nil);
        return;
    }

    NSString *issued = nil;
    if ([route->operation isEqual:@"generateLink"]) {
        issued = json[@"token"];
        if (!ValidToken(issued) || issued.length > 4096) {
            reply(0, nil, nil);
            return;
        }
    } else if (route->auth == CloudIssuesToken) {
        issued = [response valueForHTTPHeaderField:@"set-auth-token"];
        if (!issued.length) issued = json[@"token"];
        if (!ValidToken(issued)) {
            reply(0, nil, nil);
            return;
        }
    }
    if (!RemoveCredentials(json, 0)) {
        reply(0, nil, nil);
        return;
    }
    reply(status, json, issued);
}

@implementation BloodCloudTransfer {
    const CloudRoute *_route;
    NSURL *_url;
    CloudReply _completion;
    NSHTTPURLResponse *_response;
    NSMutableData *_bytes;
}

- (instancetype)initWithRoute:(const CloudRoute *)route url:(NSURL *)url completion:(CloudReply)completion {
    self = [super init];
    if (!self) return nil;
    _route = route;
    _url = url;
    _completion = [completion copy];
    return self;
}

- (void)finish:(BOOL)received {
    CloudReply reply = _completion;
    if (!reply) return;
    _completion = nil;
    if (received && _response) ReadReply(_route, _response, _bytes, reply);
    else reply(0, nil, nil);
    _response = nil;
    _bytes = nil;
}

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task
    willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request
             completionHandler:(void (^)(NSURLRequest *))reply {
    [self finish:NO];
    reply(nil);
    [task cancel];
}

- (void)URLSession:(NSURLSession *)session didReceiveChallenge:(NSURLAuthenticationChallenge *)challenge
    completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *))reply {
    BOOL trust = [challenge.protectionSpace.authenticationMethod isEqual:NSURLAuthenticationMethodServerTrust];
    NSURLSessionAuthChallengeDisposition decision = trust
        ? NSURLSessionAuthChallengePerformDefaultHandling : NSURLSessionAuthChallengeCancelAuthenticationChallenge;
    reply(decision, nil);
}

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task
    didReceiveChallenge:(NSURLAuthenticationChallenge *)challenge
      completionHandler:(void (^)(NSURLSessionAuthChallengeDisposition, NSURLCredential *))reply {
    [self URLSession:session didReceiveChallenge:challenge completionHandler:reply];
}

- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task
    didReceiveResponse:(NSURLResponse *)response completionHandler:(void (^)(NSURLSessionResponseDisposition))reply {
    NSHTTPURLResponse *http = (NSHTTPURLResponse *)response;
    if (!_completion || _response || !AcceptResponse(http, _url)) {
        [self finish:NO];
        reply(NSURLSessionResponseCancel);
        return;
    }
    _response = http;
    _bytes = [NSMutableData data];
    reply(NSURLSessionResponseAllow);
}

- (void)URLSession:(NSURLSession *)session dataTask:(NSURLSessionDataTask *)task didReceiveData:(NSData *)data {
    if (!_bytes || data.length > MaxResponseBytes - _bytes.length) {
        [self finish:NO];
        [task cancel];
        return;
    }
    [_bytes appendData:data];
}

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
    [self finish:error == nil];
}

- (void)URLSession:(NSURLSession *)session didBecomeInvalidWithError:(NSError *)error {
    [self finish:NO];
}

@end
