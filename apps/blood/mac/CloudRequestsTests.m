#import "CloudRequests.h"
#import <dispatch/dispatch.h>
#undef NDEBUG
#include <assert.h>

@interface BloodCloudRequests (Fixture)
- (instancetype)initWithSessionFactory:(NSURLSession *(^)(NSURLSessionConfiguration *,
                                                          id<NSURLSessionDataDelegate>))factory;
@end

@interface FakeCloudTask : NSObject
@property(nonatomic) BOOL resumed;
@property(nonatomic) BOOL cancelled;
@end

@implementation FakeCloudTask
- (void)resume { self.resumed = YES; }
- (void)cancel { self.cancelled = YES; }
@end

@interface FakeCloudChallenge : NSObject
@property(nonatomic, strong) NSURLProtectionSpace *protectionSpace;
@end

@implementation FakeCloudChallenge
@end

@interface FakeCloudSession : NSObject
@property(nonatomic, strong) NSURLSessionConfiguration *configuration;
@property(nonatomic, strong) id<NSURLSessionDataDelegate> delegate;
@property(nonatomic, copy) NSURLRequest *request;
@property(nonatomic, strong) FakeCloudTask *task;
@property(nonatomic) BOOL finishing;
@end

@implementation FakeCloudSession

- (NSURLSessionDataTask *)dataTaskWithRequest:(NSURLRequest *)request {
    assert(!self.task && !self.finishing);
    self.request = request;
    self.task = [FakeCloudTask new];
    return (id)self.task;
}

- (void)finishTasksAndInvalidate {
    assert(self.task.resumed);
    self.finishing = YES;
}

- (NSURLSessionResponseDisposition)receive:(NSURLResponse *)response {
    __block NSUInteger replies = 0;
    __block NSURLSessionResponseDisposition disposition = NSURLSessionResponseCancel;
    [self.delegate URLSession:(id)self dataTask:(id)self.task didReceiveResponse:response
        completionHandler:^(NSURLSessionResponseDisposition decision) {
            replies++;
            disposition = decision;
        }];
    assert(replies == 1);
    return disposition;
}

- (void)append:(NSData *)data {
    [self.delegate URLSession:(id)self dataTask:(id)self.task didReceiveData:data];
}

- (void)finish:(NSError *)error {
    [self.delegate URLSession:(id)self task:(id)self.task didCompleteWithError:error];
    [self.delegate URLSession:(id)self didBecomeInvalidWithError:nil];
}

@end

@interface CloudResult : NSObject
@property(nonatomic, strong) FakeCloudSession *session;
@property(nonatomic, strong) dispatch_group_t pending;
@property(nonatomic) NSUInteger replies;
@property(nonatomic) NSInteger status;
@property(nonatomic, strong) id json;
@property(nonatomic, copy) NSString *issued;
@end

@implementation CloudResult

- (void)expect:(NSInteger)status json:(id)json token:(NSString *)token {
    dispatch_group_wait(self.pending, DISPATCH_TIME_FOREVER);
    assert(self.replies == 1);
    assert(self.status == status);
    assert(self.json == json || [self.json isEqual:json]);
    assert(self.issued == token || [self.issued isEqual:token]);
}

@end

static BloodCloudRequests *FakeClient(NSMutableArray *sessions) {
    return [[BloodCloudRequests alloc] initWithSessionFactory:^NSURLSession *(NSURLSessionConfiguration *config,
                                                                             id<NSURLSessionDataDelegate> delegate) {
        FakeCloudSession *session = [FakeCloudSession new];
        session.configuration = config;
        session.delegate = delegate;
        [sessions addObject:session];
        return (id)session;
    }];
}

static CloudResult *Send(BloodCloudRequests *client, NSMutableArray *sessions, NSString *operation,
                         NSDictionary *payload, NSString *token) {
    CloudResult *result = [CloudResult new];
    result.pending = dispatch_group_create();
    dispatch_group_enter(result.pending);
    [client send:operation payload:payload token:token completion:^(NSInteger status, id json, NSString *issued) {
        assert(!NSThread.isMainThread);
        result.replies++;
        assert(result.replies == 1);
        result.status = status;
        result.json = json;
        result.issued = issued;
        dispatch_group_leave(result.pending);
    }];
    assert(sessions.count <= 1);
    result.session = sessions.firstObject;
    [sessions removeAllObjects];
    if (result.session) assert(result.session.task.resumed && result.session.finishing);
    return result;
}

static CloudResult *Start(NSString *operation, NSDictionary *payload, NSString *token) {
    NSMutableArray *sessions = [NSMutableArray array];
    CloudResult *result = Send(FakeClient(sessions), sessions, operation, payload, token);
    assert(result.session);
    return result;
}

static NSData *Bytes(NSString *string) {
    return [string dataUsingEncoding:NSUTF8StringEncoding];
}

static NSHTTPURLResponse *HTTP(NSURL *url, NSInteger status, NSDictionary *headers) {
    return [[NSHTTPURLResponse alloc] initWithURL:url statusCode:status HTTPVersion:@"HTTP/1.1" headerFields:headers];
}

static void Begin(FakeCloudSession *session, NSInteger status, NSDictionary *headers) {
    NSURLSessionResponseDisposition disposition = [session receive:HTTP(session.request.URL, status, headers)];
    assert(disposition == NSURLSessionResponseAllow);
}

static void Respond(CloudResult *result, NSInteger status, NSString *header, NSString *body) {
    NSDictionary *headers = header ? @{@"Set-Auth-Token": header} : @{};
    Begin(result.session, status, headers);
    if (body.length) [result.session append:Bytes(body)];
    [result.session finish:nil];
}

static NSDictionary *Login(void) {
    return @{@"email": @"a@example.test", @"password": @"fixture password"};
}

static void Reject(NSString *operation, NSDictionary *body, NSString *token) {
    NSMutableArray *sessions = [NSMutableArray array];
    CloudResult *result = Send(FakeClient(sessions), sessions, operation, body, token);
    assert(!result.session);
    [result expect:0 json:nil token:nil];
}

static void CheckConfiguration(FakeCloudSession *session) {
    NSURLSessionConfiguration *config = session.configuration;
    assert(!config.HTTPShouldSetCookies && !config.HTTPCookieStorage);
    assert(config.HTTPCookieAcceptPolicy == NSHTTPCookieAcceptPolicyNever);
    assert(!config.URLCache && !config.URLCredentialStorage);
    assert(config.requestCachePolicy == NSURLRequestReloadIgnoringLocalCacheData);
    assert(config.timeoutIntervalForRequest > 0 && config.timeoutIntervalForRequest <= 15);
    assert(config.timeoutIntervalForResource >= config.timeoutIntervalForRequest);
    assert(config.timeoutIntervalForResource <= 20);
    NSURLRequest *request = session.request;
    assert(request.timeoutInterval == config.timeoutIntervalForRequest);
    assert(request.cachePolicy == config.requestCachePolicy);
    assert(!request.HTTPShouldHandleCookies && ![request valueForHTTPHeaderField:@"Cookie"]);
    assert([[request valueForHTTPHeaderField:@"Accept"] isEqual:@"application/json"]);
    assert([[request valueForHTTPHeaderField:@"Cache-Control"] isEqual:@"no-store"]);
}

static void CheckRoute(NSString *operation, NSString *url, NSDictionary *body, NSString *token, BOOL issuesToken) {
    CloudResult *result = Start(operation, body, token);
    CheckConfiguration(result.session);
    NSURLRequest *request = result.session.request;
    assert([request.URL.absoluteString isEqual:url]);
    NSString *authorization = [request valueForHTTPHeaderField:@"Authorization"];
    if (token) assert([authorization isEqual:[@"Bearer " stringByAppendingString:token]]);
    else assert(!authorization);

    NSString *type = [request valueForHTTPHeaderField:@"Content-Type"];
    if (body) {
        NSString *method = [operation isEqual:@"enableSandboxes"] ? @"PUT" : @"POST";
        assert([request.HTTPMethod isEqual:method] && [type isEqual:@"application/json"]);
        id sent = [NSJSONSerialization JSONObjectWithData:request.HTTPBody options:0 error:NULL];
        assert([sent isEqual:body]);
        if ([method isEqual:@"PUT"]) {
            CFNumberRef version = (__bridge CFNumberRef)sent[@"statementVersion"];
            assert(CFGetTypeID(version) == CFNumberGetTypeID() && !CFNumberIsFloatType(version));
        }
    } else {
        assert([request.HTTPMethod isEqual:@"GET"] && !request.HTTPBody && !type);
    }

    if ([operation isEqual:@"generateLink"]) {
        Respond(result, 200, @"never-use-session-token", @"{\"token\":\"body-token\"}");
        [result expect:200 json:@{} token:@"body-token"];
    } else if ([operation isEqual:@"accounts"]) {
        Respond(result, 200, @"ignored", @"[{\"providerId\":\"github\",\"accessToken\":\"private\"}]");
        [result expect:200 json:@[@{@"providerId": @"github"}] token:nil];
    } else {
        Respond(result, 200, @"header-token", @"{\"token\":\"body-token\",\"ok\":true}");
        [result expect:200 json:@{@"ok": @YES} token:issuesToken ? @"header-token" : nil];
    }
    Reject(operation, body, token ? nil : @"unexpected");
}

static void CheckRoutes(void) {
    NSString *email = @"a@example.test";
    NSString *token = @"a.b-~_+/==";
    CheckRoute(@"discover", @"https://cloud.codevisor.dev/.well-known/codevisor", nil, nil, NO);
    CheckRoute(@"signIn", @"https://api.codevisor.dev/api/auth/sign-in/email", Login(), nil, YES);
    CheckRoute(@"signUp", @"https://api.codevisor.dev/api/auth/sign-up/email",
               @{@"email": email, @"password": @"fixture password", @"name": @"a"}, nil, NO);
    CheckRoute(@"verify", @"https://api.codevisor.dev/api/auth/email-otp/verify-email",
               @{@"email": email, @"otp": @"123456"}, nil, YES);
    CheckRoute(@"resendVerification", @"https://api.codevisor.dev/api/auth/email-otp/send-verification-otp",
               @{@"email": email, @"type": @"email-verification"}, nil, NO);
    CheckRoute(@"requestPasswordReset", @"https://api.codevisor.dev/api/auth/email-otp/request-password-reset",
               @{@"email": email}, nil, NO);
    CheckRoute(@"resetPassword", @"https://api.codevisor.dev/api/auth/email-otp/reset-password",
               @{@"email": email, @"otp": @"123456", @"password": @"replacement"}, nil, NO);
    CheckRoute(@"browserToken", @"https://api.codevisor.dev/api/auth/one-time-token/verify",
               @{@"token": @"one-time"}, nil, YES);
    CheckRoute(@"session", @"https://api.codevisor.dev/api/auth/get-session", nil, token, NO);
    CheckRoute(@"machines", @"https://api.codevisor.dev/api/machines", nil, token, NO);
    CheckRoute(@"relayTicket", @"https://api.codevisor.dev/api/realtime/tickets", @{}, token, NO);
    NSDictionary *changes = @{@"name":@"Build Box", @"icon":@"server.rack"};
    NSDictionary *edit = @{@"deviceId":@"a-b_c", @"changes":changes};
    CloudResult *result = Start(@"updateMachine", edit, token);
    NSURLRequest *request = result.session.request;
    assert([request.HTTPMethod isEqual:@"PATCH"]);
    assert([request.URL.absoluteString isEqual:@"https://api.codevisor.dev/api/machines/a-b_c"]);
    assert([[NSJSONSerialization JSONObjectWithData:request.HTTPBody options:0 error:NULL] isEqual:changes]);
    Respond(result, 200, nil, @"{\"ok\":true}");
    [result expect:200 json:@{@"ok":@YES} token:nil];
    Reject(@"updateMachine", edit, nil);
    for (NSString *bad in @[@"", @".", @"../", @"a?x", @"a%2fb", @"a/b"]) {
        Reject(@"updateMachine", @{@"deviceId":bad, @"changes":changes}, token);
    }
    CheckRoute(@"generateLink", @"https://api.codevisor.dev/api/auth/one-time-token/generate", nil, token, NO);
    CheckRoute(@"accounts", @"https://api.codevisor.dev/api/auth/list-accounts", nil, token, NO);
    NSString *sandbox = @"https://api.codevisor.dev/api/sandbox-consent";
    CheckRoute(@"sandboxConsent", sandbox, nil, token, NO);
    CheckRoute(@"enableSandboxes", sandbox, @{@"statementVersion": @1}, token, NO);
    CheckRoute(@"preferences", @"https://api.codevisor.dev/api/plugins/preferences", nil, token, NO);
    CheckRoute(@"consent", @"https://api.codevisor.dev/api/plugins/consent",
               @{@"pluginId": @"example/test", @"noticeVersion": @1, @"metadata": @{@"name": @"Test"}}, token, NO);
    CheckRoute(@"signOut", @"https://api.codevisor.dev/api/auth/sign-out", @{}, token, NO);
    CheckRoute(@"deleteAccount", @"https://api.codevisor.dev/api/auth/delete-user", @{}, token, NO);
}

static NSString *Repeated(NSString *value, NSUInteger length) {
    return [@"" stringByPaddingToLength:length withString:value startingAtIndex:0];
}

static void CheckInvalidInputs(void) {
    for (id operation in @[@"", @"Discover", @"session?x", @"https://u@api.codevisor.dev", NSNull.null]) {
        Reject(operation, nil, nil);
    }
    Reject(@"discover", @{}, nil);
    Reject(@"discover", nil, @"");
    Reject(@"signUp", nil, nil);
    for (NSString *get in @[@"session", @"sandboxConsent"]) Reject(get, @{}, @"test");
    for (NSString *post in @[@"signOut", @"deleteAccount"]) Reject(post, Login(), @"test");
    for (NSString *op in @[@"consent", @"enableSandboxes"]) Reject(op, nil, @"test");
    for (id body in @[@[], @{@"test": NSData.data}, @{@1: @"invalid"}]) Reject(@"consent", body, @"test");
    Reject(@"enableSandboxes", @{@"statementVersion": @1, @"userId": @"person-1"}, @"test");
    for (id version in @[@YES, @1.0, @2, @"1", NSNull.null])
        Reject(@"enableSandboxes", @{@"statementVersion": version}, @"test");
    Reject(@"signIn", @{@"token": @"wrong"}, nil);
    Reject(@"browserToken", @{@"token": @"ott", @"other": @YES}, nil);
    Reject(@"browserToken", @{}, nil);
    NSString *nul = [@"a" stringByAppendingFormat:@"%Cb", (unichar)0];
    for (id value in @[@"", @" ", @"x y", @"a\tb", @"a\r\nb", @"ümlaut", @"a@b", @"a:b", @"a,b", @"%",
                       @"=x", @"==", @"a=b", nul, @123, NSNull.null, Repeated(@"x", 8193)]) {
        Reject(@"session", nil, value);
        Reject(@"browserToken", @{@"token": value}, nil);
    }
}

static void CheckSession(void) {
    CloudResult *session = Start(@"session", nil, @"existing");
    Begin(session.session, 200, @{@"set-auth-token": @"must-ignore"});
    [session.session append:Bytes(@"{\"session\":{\"token\":\"private\"},\"us")];
    [session.session append:Bytes(@"er\":{\"id\":\"person\"}}")];
    [session.session finish:nil];
    [session expect:200 json:@{@"session": @{}, @"user": @{@"id": @"person"}} token:nil];

    CloudResult *none = Start(@"session", nil, @"existing");
    Respond(none, 200, @"must-ignore", @" \nnull\t");
    [none expect:200 json:NSNull.null token:nil];
    for (NSString *body in @[@"", @"   ", @"nul", @"null{}", @"false", @"\"null\"", @"<html>", @"[]"]) {
        CloudResult *bad = Start(@"session", nil, @"existing");
        Respond(bad, 200, nil, body);
        [bad expect:0 json:nil token:nil];
    }
    CloudResult *denied = Start(@"session", nil, @"existing");
    Respond(denied, 401, @"ignored", @"null");
    [denied expect:401 json:nil token:nil];
    CloudResult *accounts = Start(@"accounts", nil, @"existing");
    Respond(accounts, 200, nil, @"null");
    [accounts expect:0 json:nil token:nil];
}

static void CheckTokensAndErrors(void) {
    CloudResult *fallback = Start(@"signIn", Login(), nil);
    Respond(fallback, 200, nil, @"{\"token\":\"from-body\"}");
    [fallback expect:200 json:@{} token:@"from-body"];
    CloudResult *invalid = Start(@"signIn", Login(), nil);
    Respond(invalid, 200, @"bad token", @"{\"token\":\"shadow\"}");
    [invalid expect:0 json:nil token:nil];
    for (NSString *body in @[@"{}", @"{\"token\":\"bad token\"}", @"{\"token\":42}", @"{\"token\":null}"]) {
        CloudResult *missing = Start(@"signIn", Login(), nil);
        Respond(missing, 200, nil, body);
        [missing expect:0 json:nil token:nil];
    }
    CloudResult *error = Start(@"signIn", Login(), nil);
    Respond(error, 403, @"ignored", @"{\"code\":\"EMAIL_NOT_VERIFIED\",\"message\":\"private\",\"token\":\"bad\"}");
    [error expect:403 json:@{@"code": @"EMAIL_NOT_VERIFIED"} token:nil];
    CloudResult *rate = Start(@"signIn", Login(), nil);
    Respond(rate, 429, @"ignored", @"not JSON");
    [rate expect:429 json:nil token:nil];
    CloudResult *unsafe = Start(@"signIn", Login(), nil);
    Respond(unsafe, 500, nil, @"{\"code\":\"raw provider detail\"}");
    [unsafe expect:500 json:nil token:nil];
    CloudResult *empty = Start(@"signOut", nil, @"existing");
    Respond(empty, 204, @"ignored", nil);
    [empty expect:204 json:nil token:nil];
}

static void CheckRequestBounds(void) {
    NSUInteger limit = 256 * 1024;
    NSUInteger overhead = Bytes(@"{\"text\":\"\"}").length;
    NSDictionary *exact = @{@"text": Repeated(@"a", limit - overhead)};
    CloudResult *result = Start(@"consent", exact, @"existing");
    assert(result.session.request.HTTPBody.length == limit);
    Respond(result, 200, nil, @"{\"ok\":true}");
    [result expect:200 json:@{@"ok": @YES} token:nil];
    Reject(@"consent", @{@"text": Repeated(@"a", limit - overhead + 1)}, @"existing");
    Reject(@"consent", @{@"text": Repeated(@"é", limit / 2)}, @"existing");
    Reject(@"signIn", @{@"password": Repeated(@"a", limit + 1)}, nil);
    id nested = @"leaf";
    for (NSUInteger i = 0; i < 33; i++) nested = @[nested];
    Reject(@"consent", @{@"metadata": nested}, @"existing");
}

static void CheckStreamingBounds(void) {
    NSUInteger limit = 1024 * 1024;
    CloudResult *large = Start(@"session", nil, @"existing");
    NSURL *url = large.session.request.URL;
    NSHTTPURLResponse *declared = HTTP(url, 200, @{@"Content-Length": @"1048577"});
    assert([large.session receive:declared] == NSURLSessionResponseCancel);
    [large.session finish:nil];
    [large expect:0 json:nil token:nil];

    NSData *spaces = Bytes(Repeated(@" ", limit - 4));
    CloudResult *exact = Start(@"session", nil, @"existing");
    Begin(exact.session, 200, @{});
    [exact.session append:Bytes(@"null")];
    [exact.session append:spaces];
    assert(!exact.session.task.cancelled);
    [exact.session finish:nil];
    [exact expect:200 json:NSNull.null token:nil];

    CloudResult *over = Start(@"session", nil, @"existing");
    Begin(over.session, 200, @{@"Content-Length": @"4"});
    [over.session append:Bytes(@"null")];
    [over.session append:spaces];
    [over.session append:Bytes(@" ")];
    assert(over.session.task.cancelled);
    [over.session finish:nil];
    [over expect:0 json:nil token:nil];
}

static void CheckRedirects(void) {
    for (NSString *target in @[@"https://api.codevisor.dev/api/auth/list-accounts", @"https://other.invalid/"]) {
        CloudResult *result = Start(@"session", nil, @"existing");
        FakeCloudSession *session = result.session;
        NSHTTPURLResponse *redirect = HTTP(session.request.URL, 307, @{@"Location": target});
        NSURLRequest *next = [NSURLRequest requestWithURL:[NSURL URLWithString:target]];
        __block NSUInteger replies = 0;
        [session.delegate URLSession:(id)session task:(id)session.task willPerformHTTPRedirection:redirect
            newRequest:next completionHandler:^(NSURLRequest *accepted) {
                assert(!accepted);
                replies++;
            }];
        assert(replies == 1 && session.task.cancelled);
        assert([session receive:redirect] == NSURLSessionResponseCancel);
        [session finish:nil];
        [result expect:0 json:nil token:nil];
    }
}

static void CheckChallenges(void) {
    CloudResult *result = Start(@"session", nil, @"existing");
    FakeCloudSession *session = result.session;
    NSArray *methods = @[NSURLAuthenticationMethodServerTrust, NSURLAuthenticationMethodHTTPBasic,
                         NSURLAuthenticationMethodClientCertificate];
    for (NSString *method in methods) {
        FakeCloudChallenge *challenge = [FakeCloudChallenge new];
        challenge.protectionSpace = [[NSURLProtectionSpace alloc] initWithHost:session.request.URL.host
            port:443 protocol:@"https" realm:nil authenticationMethod:method];
        __block NSUInteger replies = 0;
        void (^reply)(NSURLSessionAuthChallengeDisposition, NSURLCredential *) =
            ^(NSURLSessionAuthChallengeDisposition decision, NSURLCredential *credential) {
                assert(!credential);
                if ([method isEqual:NSURLAuthenticationMethodServerTrust])
                    assert(decision == NSURLSessionAuthChallengePerformDefaultHandling);
                else assert(decision == NSURLSessionAuthChallengeCancelAuthenticationChallenge);
                replies++;
            };
        [session.delegate URLSession:(id)session didReceiveChallenge:(id)challenge completionHandler:reply];
        assert(replies == 1);
        [session.delegate URLSession:(id)session task:(id)session.task
            didReceiveChallenge:(id)challenge completionHandler:reply];
        assert(replies == 2);
    }
    [session finish:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorCancelled userInfo:nil]];
    [result expect:0 json:nil token:nil];
}

static void CheckUnexpectedResponses(void) {
    for (NSString *target in @[@"http://api.codevisor.dev/api/auth/get-session",
                               @"https://user:pass@api.codevisor.dev/api/auth/get-session",
                               @"https://api.codevisor.dev.invalid/api/auth/get-session",
                               @"https://api.codevisor.dev/api/auth/get-session?next=1",
                               @"https://api.codevisor.dev/api/auth/list-accounts"]) {
        CloudResult *result = Start(@"session", nil, @"existing");
        NSHTTPURLResponse *response = HTTP([NSURL URLWithString:target], 401, @{});
        assert([result.session receive:response] == NSURLSessionResponseCancel);
        [result.session finish:nil];
        [result expect:0 json:nil token:nil];
    }
    NSURL *url = [NSURL URLWithString:@"https://cloud.codevisor.dev/.well-known/codevisor"];
    NSURLResponse *plain = [[NSURLResponse alloc] initWithURL:url MIMEType:@"application/json"
                                       expectedContentLength:2 textEncodingName:nil];
    for (NSURLResponse *response in @[HTTP(url, 302, @{}), plain]) {
        CloudResult *result = Start(@"discover", nil, nil);
        assert([result.session receive:response] == NSURLSessionResponseCancel);
        [result.session finish:nil];
        [result expect:0 json:nil token:nil];
    }
}

static void CheckInterrupted(void) {
    NSError *error = [NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorTimedOut userInfo:nil];
    CloudResult *interrupted = Start(@"session", nil, @"existing");
    Begin(interrupted.session, 200, @{});
    [interrupted.session append:Bytes(@"null")];
    [interrupted.session finish:error];
    [interrupted expect:0 json:nil token:nil];

    CloudResult *missing = Start(@"discover", nil, nil);
    [missing.session finish:nil];
    [missing expect:0 json:nil token:nil];
    CloudResult *invalidated = Start(@"signIn", Login(), nil);
    [invalidated.session.delegate URLSession:(id)invalidated.session didBecomeInvalidWithError:error];
    [invalidated expect:0 json:nil token:nil];
}

static void CheckOverlapping(void) {
    NSMutableArray *sessions = [NSMutableArray array];
    BloodCloudRequests *client = FakeClient(sessions);
    CloudResult *first = Send(client, sessions, @"signIn", Login(), nil);
    Begin(first.session, 200, @{@"set-auth-token": @"first"});
    [first.session append:Bytes(@"{\"user\":")];
    CloudResult *second = Send(client, sessions, @"browserToken", @{@"token": @"ott"}, nil);
    Respond(second, 200, @"second", @"{\"session\":{\"token\":\"private\"}}");
    [second expect:200 json:@{@"session": @{}} token:@"second"];
    [first.session append:Bytes(@"{\"id\":\"a\"}}")];
    [first.session finish:nil];
    [first expect:200 json:@{@"user": @{@"id": @"a"}} token:@"first"];
}

int main(void) {
    @autoreleasepool {
        CheckRoutes();
        CheckInvalidInputs();
        CheckSession();
        CheckTokensAndErrors();
        CheckRequestBounds();
        CheckStreamingBounds();
        CheckRedirects();
        CheckChallenges();
        CheckUnexpectedResponses();
        CheckInterrupted();
        CheckOverlapping();
    }
    return 0;
}
