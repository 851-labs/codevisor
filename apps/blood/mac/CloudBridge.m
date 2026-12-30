#import "CloudAccount.h"
#import "CloudIdentity.h"
#import "CloudRequests.h"
#include <node_api.h>

@interface BloodAccountJob : NSObject
@property(nonatomic) napi_async_work handle;
@property(nonatomic) napi_deferred promise;
@property(nonatomic, strong) NSData *input;
@property(nonatomic, strong) NSData *output;
@end

@implementation BloodAccountJob
@end

static void Execute(napi_env env, void *data) {
    (void)env;
    @autoreleasepool {
        BloodAccountJob *job = (__bridge BloodAccountJob *)data;
        @try {
            NSDictionary *input = [NSJSONSerialization JSONObjectWithData:job.input options:0 error:NULL];
            job.input = nil;
            if (![input isKindOfClass:NSDictionary.class] || input.count != 2) return;
            BloodCloudAccount *cloud = [[BloodCloudAccount alloc] initWithIdentity:[BloodCloudIdentity new]
                                                                          requests:[BloodCloudRequests new]];
            NSDictionary *result = [cloud perform:input[@"op"] fields:input[@"fields"]];
            NSData *encoded = [NSJSONSerialization dataWithJSONObject:result options:0 error:NULL];
            if (encoded.length <= 1024 * 1024) job.output = encoded;
        } @catch (NSException *exception) {
            job.output = nil;
        }
    }
}

static void Complete(napi_env env, napi_status status, void *data) {
    @autoreleasepool {
        BloodAccountJob *job = (__bridge_transfer BloodAccountJob *)data;
        if (!env) return;
        napi_value value;
        if (status == napi_ok && job.output.length &&
            napi_create_string_utf8(env, job.output.bytes, job.output.length, &value) == napi_ok) {
            napi_resolve_deferred(env, job.promise, value);
        } else if (napi_get_undefined(env, &value) == napi_ok) {
            napi_reject_deferred(env, job.promise, value);
        }
        napi_delete_async_work(env, job.handle);
    }
}

napi_value BloodAccount(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        size_t count = 2, length = 0;
        napi_value args[2], label, promise;
        if (napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok || count != 1 ||
            napi_get_value_string_utf8(env, args[0], NULL, 0, &length) != napi_ok ||
            !length || length > 128 * 1024) {
            napi_throw_type_error(env, NULL, "Invalid Cloud request");
            return NULL;
        }
        BloodAccountJob *job = [BloodAccountJob new];
        NSMutableData *input = [NSMutableData dataWithLength:length + 1];
        size_t read = 0;
        napi_deferred deferred;
        if (napi_get_value_string_utf8(env, args[0], input.mutableBytes, input.length, &read) != napi_ok ||
            read != length || napi_create_string_utf8(env, "Blood Account", NAPI_AUTO_LENGTH, &label) != napi_ok ||
            napi_create_promise(env, &deferred, &promise) != napi_ok) {
            napi_throw_error(env, NULL, "Cloud request unavailable");
            return NULL;
        }
        input.length = read;
        job.input = input;
        job.promise = deferred;
        void *retained = (__bridge_retained void *)job;
        napi_async_work work = NULL;
        if (napi_create_async_work(env, NULL, label, Execute, Complete, retained, &work) == napi_ok) {
            job.handle = work;
            if (napi_queue_async_work(env, work) == napi_ok) return promise;
            napi_delete_async_work(env, work);
        }
        (void)CFBridgingRelease(retained);
        napi_throw_error(env, NULL, "Couldn’t start Cloud request");
        return NULL;
    }
}
