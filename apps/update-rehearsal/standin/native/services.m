#import "answers.h"

#import <ServiceManagement/ServiceManagement.h>
#include <libproc.h>
#include <signal.h>
#include <sys/sysctl.h>

static int64_t answerOf(SMAppService *service) {
    switch (service.status) {
        case SMAppServiceStatusEnabled: return StandinWorks;
        case SMAppServiceStatusNotRegistered: return StandinNotAsked;
        case SMAppServiceStatusRequiresApproval: return StandinRefused;
        default: return StandinMissing;
    }
}

int64_t standin_login_item(void) { return answerOf(SMAppService.mainAppService); }

int64_t standin_register_agent(const uint8_t *name, size_t length) {
    SMAppService *agent = [SMAppService agentServiceWithPlistName:StandinText(name, length)];
    NSError *error = nil;
    if (agent.status != SMAppServiceStatusEnabled && ![agent registerAndReturnError:&error]) {
        NSLog(@"The server agent could not be registered: %@", error);
        return error.code == kSMErrorLaunchDeniedByUser ? StandinRefused : error.code;
    }
    return answerOf(agent);
}

int64_t standin_is_ours(int64_t process) {
    char path[PROC_PIDPATHINFO_MAXSIZE];
    if (process <= 1 || proc_pidpath((pid_t)process, path, sizeof path) <= 0) return 0;
    return [@(path) hasPrefix:[NSBundle.mainBundle.bundlePath stringByAppendingString:@"/"]];
}

void standin_end(int64_t process) {
    if (standin_is_ours(process)) kill((pid_t)process, SIGKILL);
}

int64_t standin_build(void) {
    return [[NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleVersion"] integerValue];
}

int64_t standin_is_virtual(void) {
    int answer = 0;
    size_t size = sizeof answer;
    return sysctlbyname("kern.hv_vmm_present", &answer, &size, NULL, 0) == 0 && answer == 1;
}
