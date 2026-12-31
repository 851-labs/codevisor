#import "CloudAccount.h"
#import "CloudAgent.h"
#import "CloudDevice.h"
#import "CloudIdentity.h"
#import "CloudRequests.h"

static BOOL Text(id value, NSUInteger limit) {
    return [value isKindOfClass:NSString.class] && [value length] > 0 && [value length] <= limit &&
        [value rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location == NSNotFound;
}

static BOOL SessionToken(id value) {
    if (!Text(value, 8192)) return NO;
    for (NSUInteger i = 0; i < [value length]; ++i) {
        unichar c = [value characterAtIndex:i];
        if (c < 33 || c > 126) return NO;
    }
    return YES;
}

static BOOL Success(NSInteger status) {
    return status >= 200 && status < 300;
}

static NSDictionary *Failure(void) {
    return @{@"ok": @NO};
}

static NSDictionary *SignedOut(void) {
    return @{@"user": NSNull.null};
}

static NSDictionary *User(id payload) {
    if (![payload isKindOfClass:NSDictionary.class]) return nil;
    id user = payload[@"user"];
    if (![user isKindOfClass:NSDictionary.class] || !Text(user[@"id"], 256)) return nil;
    NSMutableDictionary *result = [@{@"id": user[@"id"]} mutableCopy];
    for (NSString *key in @[@"name", @"email"]) {
        if (Text(user[key], 512)) result[key] = user[key];
    }
    return result;
}

static NSArray *Providers(id payload) {
    if (![payload isKindOfClass:NSArray.class] || [payload count] > 128) return nil;
    NSMutableArray *result = [NSMutableArray array];
    for (id item in payload) {
        if (![item isKindOfClass:NSDictionary.class]) return nil;
        id provider = item[@"providerId"];
        if (!Text(provider, 128)) return nil;
        if ([@[@"github", @"apple", @"credential"] containsObject:provider] && ![result containsObject:provider])
            [result addObject:provider];
    }
    return result;
}

static BOOL TrimmedText(id value, NSUInteger limit) {
    if (!Text(value, limit)) return NO;
    NSCharacterSet *space = NSCharacterSet.whitespaceAndNewlineCharacterSet;
    return [value isEqual:[value stringByTrimmingCharactersInSet:space]] &&
        [value rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location == NSNotFound;
}

static BOOL StatementVersion(id value) {
    if (![value isKindOfClass:NSNumber.class] || CFGetTypeID((__bridge CFTypeRef)value) != CFNumberGetTypeID())
        return NO;
    if (CFNumberIsFloatType((__bridge CFNumberRef)value)) return NO;
    const long long maxSafeInteger = 9007199254740991LL;
    long long version = [value longLongValue];
    return version > 0 && version <= maxSafeInteger;
}

static BOOL AgentSelection(NSDictionary *fields) {
    id time = fields[@"connectedAt"];
    return fields.count == 4 && BloodAgentID(fields[@"clientId"]) && TrimmedText(fields[@"name"], 512) &&
        ([time isEqual:@""] || TrimmedText(time, 128));
}

static NSDictionary *AgentListing(id payload, NSDictionary *record) {
    if (![payload isKindOfClass:NSDictionary.class]) return nil;
    NSArray *apps = payload[@"apps"];
    if (![apps isKindOfClass:NSArray.class] || apps.count > 4096) return nil;
    NSMutableArray *rows = [NSMutableArray array];
    NSMutableSet *seen = [NSMutableSet set];
    for (NSDictionary *app in apps) {
        if (![app isKindOfClass:NSDictionary.class]) return nil;
        NSString *clientId = app[@"clientId"];
        NSString *name = app[@"name"];
        if (!BloodAgentID(clientId) || [seen containsObject:clientId] || !TrimmedText(name, 512)) return nil;
        [seen addObject:clientId];
        NSMutableDictionary *row = [@{@"clientId": clientId, @"name": name} mutableCopy];
        id time = app[@"connectedAt"];
        if (time && time != NSNull.null) {
            if (!TrimmedText(time, 128)) return nil;
            row[@"connectedAt"] = time;
        }
        for (NSString *value in row.allValues) {
            if ([value containsString:record[@"token"]]) return nil;
        }
        [rows addObject:row];
    }
    NSMutableDictionary *result = [@{@"userId": record[@"userId"], @"apps": rows} mutableCopy];
    id url = payload[@"mcpUrl"];
    if (url && url != NSNull.null) {
        if (![url isEqual:@"https://cloud.codevisor.dev/mcp"]) return nil;
        result[@"mcpUrl"] = url;
    }
    return result;
}

static NSString *SelectedClient(NSArray *apps, NSDictionary *fields) {
    for (NSDictionary *app in apps) {
        if (![app[@"clientId"] isEqualToString:fields[@"clientId"]]) continue;
        NSString *time = app[@"connectedAt"] ?: @"";
        if (![app[@"name"] isEqualToString:fields[@"name"]] || ![time isEqualToString:fields[@"connectedAt"]])
            return nil;
        return app[@"clientId"];
    }
    return nil;
}

static NSDictionary *EmailBody(NSString *operation, NSDictionary *fields) {
    NSString *email = fields[@"email"];
    if (!Text(email, 254)) return nil;
    NSArray *parts = [email componentsSeparatedByString:@"@"];
    if (parts.count != 2 || ![parts[0] length] || ![parts[1] length]) return nil;
    if ([email rangeOfCharacterFromSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].location != NSNotFound)
        return nil;
    NSMutableDictionary *body = [@{@"email": email} mutableCopy];
    BOOL signup = [operation isEqual:@"signUp"];
    BOOL reset = [operation isEqual:@"resetPassword"];
    BOOL verify = [operation isEqual:@"verify"];
    BOOL login = [operation isEqual:@"signIn"];
    BOOL resend = [operation isEqual:@"resendVerification"];
    if (!signup && !reset && !verify && !login && !resend && ![operation isEqual:@"requestPasswordReset"])
        return nil;
    NSUInteger count = 1;
    if (reset || signup || login) {
        if (!Text(fields[@"password"], 4096)) return nil;
        body[@"password"] = fields[@"password"];
        ++count;
    }
    if (reset || verify) {
        NSString *code = fields[@"code"];
        if (!Text(code, 6) || code.length != 6) return nil;
        for (NSUInteger i = 0; i < 6; ++i)
            if ([code characterAtIndex:i] < '0' || [code characterAtIndex:i] > '9') return nil;
        body[@"otp"] = code;
        ++count;
    }
    if (resend) body[@"type"] = @"email-verification";
    if (signup) body[@"name"] = parts[0];
    return fields.count == count ? body : nil;
}

@interface BloodCloudReply : NSObject
@property(nonatomic) NSInteger status;
@property(nonatomic, strong) id payload;
@property(nonatomic, copy) NSString *token;
@end

@implementation BloodCloudReply
@end

@implementation BloodCloudAccount {
    BloodCloudIdentity *_identity;
    BloodCloudRequests *_requests;
}

- (instancetype)initWithIdentity:(BloodCloudIdentity *)identity requests:(BloodCloudRequests *)requests {
    if ((self = [super init])) {
        _identity = identity;
        _requests = requests;
    }
    return self;
}

- (BloodCloudReply *)send:(NSString *)operation body:(NSDictionary *)body token:(NSString *)token {
    BloodCloudReply *result = [BloodCloudReply new];
    dispatch_semaphore_t ready = dispatch_semaphore_create(0);
    [_requests send:operation payload:body token:token completion:^(NSInteger status, id json, NSString *header) {
        result.status = status;
        result.payload = json;
        result.token = header;
        dispatch_semaphore_signal(ready);
    }];
    if (dispatch_semaphore_wait(ready, dispatch_time(DISPATCH_TIME_NOW, 25 * NSEC_PER_SEC))) return nil;
    return result;
}

- (BOOL)unchanged:(NSDictionary *)record {
    NSError *error = nil;
    NSDictionary *current = [_identity session:&error];
    return !error && (record ? [record isEqual:current] : !current);
}

- (NSDictionary *)session:(NSDictionary *)stored newToken:(NSString *)newToken email:(NSString *)email {
    NSString *token = newToken ?: stored[@"token"];
    if (!SessionToken(token)) return Failure();
    BloodCloudReply *reply = [self send:@"session" body:nil token:token];
    if (stored && (reply.status == 401 || (reply.status == 200 && reply.payload == NSNull.null))) {
        if (![self unchanged:stored] || ![_identity clear:NULL]) return Failure();
        return SignedOut();
    }
    if (!Success(reply.status)) return Failure();
    NSDictionary *user = User(reply.payload);
    if (!user || (stored && ![stored[@"userId"] isEqual:user[@"id"]])) return Failure();
    if (email && (!user[@"email"] || [email caseInsensitiveCompare:user[@"email"]] != NSOrderedSame))
        return Failure();
    BloodCloudReply *providers = [self send:@"accounts" body:nil token:token];
    if (![self unchanged:stored]) return Failure();
    if (newToken && ![_identity save:@{@"userId": user[@"id"], @"token": token} error:NULL]) {
        [self send:@"signOut" body:@{} token:token];
        return @{@"reason": @"storageFailed"};
    }
    NSMutableDictionary *result = [@{@"user": user} mutableCopy];
    NSArray *linked = Success(providers.status) ? Providers(providers.payload) : nil;
    if (linked) result[@"providers"] = linked;
    return result;
}

- (NSArray *)advertised {
    BloodCloudReply *reply = [self send:@"discover" body:nil token:nil];
    if (reply.status != 200 || ![reply.payload isKindOfClass:NSDictionary.class]) return nil;
    NSDictionary *info = reply.payload;
    if (![info[@"service"] isEqual:@"codevisor-cloud"]) return nil;
    id endpoints = info[@"endpoints"];
    if (endpoints && (![endpoints isKindOfClass:NSDictionary.class] || !Text(endpoints[@"realtime"], 2048) ||
        ![endpoints[@"api"] isEqual:@"https://api.codevisor.dev"])) return nil;
    id providers = info[@"authProviders"];
    if (![providers isKindOfClass:NSArray.class] || [providers count] > 64) return nil;
    for (id provider in providers) if (!Text(provider, 64)) return nil;
    return providers;
}

- (NSDictionary *)authenticate:(NSString *)op fields:(NSDictionary *)fields {
    NSDictionary *body = EmailBody(op, fields);
    if (!body) return Failure();
    if (![[self advertised] containsObject:@"email"]) return @{@"reason": @"emailUnavailable"};
    BloodCloudReply *reply = [self send:op body:body token:nil];
    id data = [reply.payload isKindOfClass:NSDictionary.class] ? reply.payload : nil;
    if (!Success(reply.status)) {
        if (reply.status == 429) return @{@"reason": @"rateLimited"};
        if ([data[@"code"] isEqual:@"EMAIL_NOT_VERIFIED"]) return @{@"reason": @"emailNotVerified"};
        if ([data[@"code"] isEqual:@"EMAIL_DELIVERY_FAILED"]) return @{@"reason": @"emailDeliveryFailed"};
        return Failure();
    }
    if (![op isEqual:@"signIn"] && ![op isEqual:@"verify"]) return @{@"ok": @YES};
    NSString *token = reply.token.length ? reply.token : data[@"token"];
    if (!SessionToken(token)) return Failure();
    return [self session:nil newToken:token email:fields[@"email"]];
}

- (BOOL)verifiedSession:(NSDictionary *)record {
    BloodCloudReply *session = [self send:@"session" body:nil token:record[@"token"]];
    return session.status == 200 && [User(session.payload)[@"id"] isEqual:record[@"userId"]] &&
        [self unchanged:record];
}

- (NSDictionary *)sandboxConsent:(NSString *)operation fields:(NSDictionary *)fields record:(NSDictionary *)record {
    BOOL writing = [operation isEqual:@"enableSandboxes"];
    if (!writing && fields.count) return Failure();
    if (!writing && !record) return @{@"userId": NSNull.null};

    NSString *userId = record[@"userId"];
    NSString *token = record[@"token"];
    if (!TrimmedText(userId, 256) || !SessionToken(token) || [userId containsString:token]) return Failure();
    NSDictionary *body = nil;
    if (writing) {
        id version = fields[@"statementVersion"];
        if (fields.count != 2 || ![userId isEqual:fields[@"userId"]] ||
            !StatementVersion(version) || ![version isEqual:@1]) return Failure();
        body = @{@"statementVersion": version};
    }

    if (![self verifiedSession:record]) return Failure();
    BloodCloudReply *reply = [self send:operation body:body token:token];
    if (![self unchanged:record]) return Failure();
    if (writing && reply.status == 409) return @{@"status": @409};
    if (reply.status != 200 || ![reply.payload isKindOfClass:NSDictionary.class]) return Failure();

    id agreed = reply.payload[@"agreed"];
    id version = reply.payload[@"statementVersion"];
    if (![agreed isKindOfClass:NSNumber.class] || CFGetTypeID((__bridge CFTypeRef)agreed) != CFBooleanGetTypeID())
        return Failure();
    if (!StatementVersion(version)) return Failure();
    if (writing && (![agreed boolValue] || ![version isEqual:body[@"statementVersion"]])) return Failure();
    return @{@"userId": userId, @"agreed": agreed, @"statementVersion": version};
}

- (NSDictionary *)pluginRequest:(NSString *)op fields:(NSDictionary *)fields record:(NSDictionary *)record {
    NSString *userId = record[@"userId"];
    if (!SessionToken(record[@"token"])) return Failure();
    BOOL writing = [op isEqual:@"consent"];
    if (writing && (fields.count != 2 || ![userId isEqual:fields[@"userId"]] ||
        ![fields[@"body"] isKindOfClass:NSDictionary.class])) return Failure();
    if (!writing && fields.count) return Failure();
    BloodCloudReply *reply = [self send:op body:fields[@"body"] token:record[@"token"]];
    if (![self unchanged:record]) return Failure();
    if (writing && reply.status == 400) return @{@"status": @400};
    if (reply.status != 200 || ![reply.payload isKindOfClass:NSDictionary.class]) return Failure();
    if (writing) return @{@"ok": @([reply.payload[@"ok"] isEqual:@YES])};
    NSArray *blocked = reply.payload[@"blockedPublishers"];
    if (![blocked isKindOfClass:NSArray.class] || blocked.count > 10000) return Failure();
    for (id name in blocked) if (!Text(name, 200)) return Failure();
    return @{@"userId": userId, @"blockedPublishers": blocked};
}

- (NSDictionary *)browser:(NSString *)operation fields:(NSDictionary *)fields record:(NSDictionary *)record {
    NSArray *supported = @[@"github", @"apple"];
    if ([operation isEqual:@"loginMethods"]) {
        if (fields.count) return Failure();
        NSArray *providers = [self advertised];
        if (!providers) return Failure();
        NSMutableOrderedSet *methods = [NSMutableOrderedSet orderedSet];
        for (NSString *method in providers) if ([supported containsObject:method]) [methods addObject:method];
        return @{@"methods": methods.array};
    }
    NSString *provider = fields[@"provider"];
    if (![supported containsObject:provider] || ![fields[@"userId"] isEqual:record[@"userId"] ?: NSNull.null])
        return Failure();
    if (record && !SessionToken(record[@"token"])) return Failure();
    if ([operation isEqual:@"beginBrowser"]) {
        if (fields.count != 2 || ![[self advertised] containsObject:provider] || ![self unchanged:record])
            return Failure();
        if (!record) return @{@"link": @""};
        BloodCloudReply *reply = [self send:@"generateLink" body:nil token:record[@"token"]];
        if (reply.status != 200 || !SessionToken(reply.token) || reply.token.length > 4096 ||
            [reply.token isEqual:record[@"token"]] || ![self unchanged:record]) return Failure();
        return @{@"link": reply.token};
    }
    NSString *code = fields[@"code"];
    if (fields.count != 3 || !SessionToken(code) || code.length > 4096) return Failure();
    BloodCloudReply *reply = [self send:@"browserToken" body:@{@"token": code} token:nil];
    if (reply.status != 200 || !SessionToken(reply.token) || ![self unchanged:record]) return Failure();
    if (!record) return [self session:nil newToken:reply.token email:nil];
    if (![reply.token isEqual:record[@"token"]]) return Failure();
    return [self session:record newToken:nil email:nil];
}

- (NSDictionary *)relay:(NSDictionary *)record fields:(NSDictionary *)fields {
    NSString *user = record[@"userId"];
    NSString *token = record[@"token"];
    if (fields.count != 1 || !TrimmedText(user, 256) || ![user isEqual:fields[@"userId"]] ||
        !SessionToken(token) || [user containsString:token] || ![self verifiedSession:record]) return Failure();
    BloodCloudReply *reply = [self send:@"relayTicket" body:nil token:token];
    if (reply.status != 200 || ![reply.payload isKindOfClass:NSDictionary.class] || ![self unchanged:record])
        return Failure();
    NSString *ticket = reply.payload[@"ticket"];
    NSString *expiry = reply.payload[@"expiresAt"];
    if (!SessionToken(ticket) || [ticket containsString:token] || !TrimmedText(expiry, 32) ||
        [expiry containsString:token]) return Failure();
    return @{@"userId": user, @"ticket": ticket, @"expiresAt": expiry};
}

- (NSDictionary *)devices:(NSDictionary *)record keys:(BOOL)keys sandbox:(BOOL)sandbox {
    if (!record) return @{@"userId": NSNull.null, @"machines": @[]};
    if (!SessionToken(record[@"token"]) || (keys && ![self verifiedSession:record])) return Failure();
    BloodCloudReply *reply = [self send:@"machines" body:nil token:record[@"token"]];
    if (reply.status != 200 || ![reply.payload isKindOfClass:NSDictionary.class] || ![self unchanged:record])
        return Failure();
    NSArray *list = reply.payload[@"machines"];
    if (![list isKindOfClass:NSArray.class] || list.count > 4096) return Failure();
    NSMutableArray *verified = [NSMutableArray array];
    NSMutableSet *seen = [NSMutableSet set];
    for (NSDictionary *device in list) {
        if (![device isKindOfClass:NSDictionary.class]) return Failure();
        if (device[@"ephemeral"] && !sandbox) continue;
        NSString *key = device[@"deviceId"];
        if (!BloodDeviceID(key) || [seen containsObject:key] || !Text(device[@"name"], 512) ||
            !Text(device[@"lastSeenAt"], 128) || ![device[@"online"] isKindOfClass:NSNumber.class] ||
            CFGetTypeID((__bridge CFTypeRef)device[@"online"]) != CFBooleanGetTypeID()) return Failure();
        [seen addObject:key];
        NSMutableDictionary *row = [@{@"deviceId":key, @"name":device[@"name"], @"online":device[@"online"],
                                       @"lastSeenAt":device[@"lastSeenAt"]} mutableCopy];
        for (NSString *field in @[@"os", @"appVersion", @"serverId", @"icon"]) {
            if (!device[field]) continue;
            if (!Text(device[field], 256)) return Failure();
            row[field] = device[field];
        }
        if (device[@"ephemeral"]) {
            NSDictionary *origin = device[@"ephemeral"];
            if (![origin isKindOfClass:NSDictionary.class] || !BloodDeviceID(origin[@"ownerDeviceId"]) ||
                !BloodDeviceID(origin[@"provider"])) return Failure();
            row[@"ephemeral"] = @{@"provider":origin[@"provider"], @"ownerDeviceId":origin[@"ownerDeviceId"]};
        }
        if (keys && device[@"publicKey"]) {
            NSString *value = device[@"publicKey"];
            if (!Text(value, 43) || value.length != 43 || [value isEqual:record[@"token"]]) return Failure();
            row[@"publicKey"] = value;
        }
        [verified addObject:row];
    }
    return @{@"userId":record[@"userId"], @"machines":verified};
}

- (NSDictionary *)updateDevice:(NSDictionary *)fields record:(NSDictionary *)record {
    if (fields.count != 3 || ![record[@"userId"] isEqual:fields[@"userId"]] ||
        !BloodDeviceID(fields[@"deviceId"]) || !BloodMachinePatch(fields[@"changes"]) ||
        !SessionToken(record[@"token"])) return Failure();
    NSDictionary *body = @{@"deviceId":fields[@"deviceId"], @"changes":fields[@"changes"]};
    BloodCloudReply *reply = [self send:@"updateMachine" body:body token:record[@"token"]];
    if (reply.status != 200 || ![self unchanged:record] || ![reply.payload isKindOfClass:NSDictionary.class] ||
        reply.payload[@"ok"] != (__bridge id)kCFBooleanTrue) return Failure();
    return @{@"ok": @YES};
}

- (NSDictionary *)agents:(NSString *)operation fields:(NSDictionary *)fields record:(NSDictionary *)record {
    NSString *userId = record[@"userId"];
    NSString *token = record[@"token"];
    if (!TrimmedText(userId, 256) || ![userId isEqual:fields[@"userId"]] || !SessionToken(token) ||
        [userId isEqual:token]) return Failure();
    BOOL disconnect = [operation isEqual:@"disconnectAgent"];
    if (disconnect && !AgentSelection(fields)) return Failure();
    if (!disconnect && fields.count != 1) return Failure();

    if (![self verifiedSession:record]) return Failure();

    BloodCloudReply *reply = [self send:@"connectedAgents" body:nil token:token];
    if (reply.status != 200) return Failure();
    NSDictionary *listing = AgentListing(reply.payload, record);
    if (!listing) return Failure();
    if (!disconnect) {
        if (![self unchanged:record]) return Failure();
        return listing;
    }

    NSString *clientId = SelectedClient(listing[@"apps"], fields);
    if (!clientId || ![self unchanged:record]) return Failure();
    NSDictionary *body = @{@"clientId": clientId};
    BloodCloudReply *deleted = [self send:@"disconnectAgent" body:body token:token];
    if (deleted.status != 204 || deleted.payload || ![self unchanged:record]) return Failure();
    return @{@"ok": @YES, @"userId": userId};
}

- (NSDictionary *)deleteAccount:(NSDictionary *)fields record:(NSDictionary *)record {
    if (fields.count != 1 || ![record[@"userId"] isEqual:fields[@"userId"]] || !SessionToken(record[@"token"]))
        return Failure();
    NSString *token = record[@"token"];
    BloodCloudReply *session = [self send:@"session" body:nil token:token];
    if (session.status == 429) return @{@"reason": @"rateLimited"};
    if (session.status != 200 || ![User(session.payload)[@"id"] isEqual:record[@"userId"]] ||
        ![self unchanged:record]) return @{@"reason": @"checkAccount"};
    BloodCloudReply *reply = [self send:@"deleteAccount" body:@{} token:token];
    if (![self unchanged:record]) return @{@"reason": @"unconfirmed"};
    if (reply.status == 429) return @{@"reason": @"rateLimited"};
    NSDictionary *body = [reply.payload isKindOfClass:NSDictionary.class] ? reply.payload : nil;
    if (reply.status == 401 || (reply.status == 400 && [body[@"code"] isEqual:@"SESSION_EXPIRED"]))
        return @{@"reason": @"signInAgain"};
    if (!(reply.status == 204 || (Success(reply.status) && body[@"success"] == (__bridge id)kCFBooleanTrue &&
          [body[@"message"] isEqual:@"User deleted"]))) return @{@"reason": @"unconfirmed"};
    if (![_identity clear:NULL]) return @{@"reason": @"cleanupFailed"};
    return @{@"deleted": @YES, @"user": NSNull.null};
}

- (NSDictionary *)perform:(NSString *)operation fields:(NSDictionary *)fields {
    if (!Text(operation, 32) || ![fields isKindOfClass:NSDictionary.class]) return Failure();
    @synchronized (BloodCloudAccount.class) {
        NSError *error = nil;
        NSDictionary *record = [_identity session:&error];
        if (error) return @{@"reason": @"storageFailed"};
        if ([operation isEqual:@"sandboxConsent"] || [operation isEqual:@"enableSandboxes"])
            return [self sandboxConsent:operation fields:fields record:record];
        if ([operation isEqual:@"relayTicket"]) return [self relay:record fields:fields];
        BOOL boxes = [operation isEqual:@"sandboxKeys"];
        if (boxes || [operation isEqual:@"machines"] || [operation isEqual:@"machineKeys"])
            return fields.count ? Failure() : [self devices:record keys:![operation isEqual:@"machines"] sandbox:boxes];
        if ([operation isEqual:@"updateMachine"]) return [self updateDevice:fields record:record];
        if ([operation isEqual:@"connectedAgents"] || [operation isEqual:@"disconnectAgent"])
            return [self agents:operation fields:fields record:record];
        if ([operation isEqual:@"loginMethods"] || [operation isEqual:@"beginBrowser"] ||
            [operation isEqual:@"completeBrowser"]) return [self browser:operation fields:fields record:record];
        if ([operation isEqual:@"status"]) {
            if (fields.count) return Failure();
            return record ? [self session:record newToken:nil email:nil] : SignedOut();
        }
        if ([operation isEqual:@"preferences"] && !record && !fields.count)
            return @{@"userId": NSNull.null, @"blockedPublishers": @[]};
        if ([operation isEqual:@"preferences"] || [operation isEqual:@"consent"])
            return [self pluginRequest:operation fields:fields record:record];
        if ([operation isEqual:@"deleteAccount"]) return [self deleteAccount:fields record:record];
        if ([operation isEqual:@"signOut"]) {
            if (!record) return SignedOut();
            if (fields.count != 1 || ![record[@"userId"] isEqual:fields[@"userId"]]) return Failure();
            if (![_identity clear:NULL]) return Failure();
            [self send:@"signOut" body:@{} token:record[@"token"]];
            return SignedOut();
        }
        if (record) return Failure();
        return [self authenticate:operation fields:fields];
    }
}

@end
