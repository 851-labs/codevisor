#import <ServiceManagement/ServiceManagement.h>
#include <stdatomic.h>

enum Answer { Pending = 0, Started = 1, TurnedOff = 2, Refused = 3 };
static _Atomic(int64_t) g_answer;

static enum Answer answerFor(SMAppService *agent, NSError *error) {
    if (agent.status == SMAppServiceStatusRequiresApproval) return TurnedOff;
    if (error.code == kSMErrorLaunchDeniedByUser) return TurnedOff;
    return agent.status == SMAppServiceStatusEnabled ? Started : Refused;
}

static void registerAgent(SMAppService *agent) {
    NSError *error = nil;
    if (![agent registerAndReturnError:&error]) NSLog(@"The server could not be registered: %@", error);
    atomic_store(&g_answer, answerFor(agent, error));
}

void installed_start_agent(const uint8_t *name, size_t length) {
    NSString *file = [[NSString alloc] initWithBytes:name length:length encoding:NSUTF8StringEncoding];
    atomic_store(&g_answer, Pending);
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        SMAppService *agent = [SMAppService agentServiceWithPlistName:file];
        if (agent.status != SMAppServiceStatusEnabled) return registerAgent(agent);
        [agent unregisterWithCompletionHandler:^(NSError *error) {
            if (error) NSLog(@"The server that runs could not be ended: %@", error);
            registerAgent(agent);
        }];
    });
}

int64_t installed_agent_answer(void) { return atomic_load(&g_answer); }
