#import <Foundation/Foundation.h>
#import <Network/Network.h>
#include <arpa/inet.h>
#include <ifaddrs.h>
#include <net/if.h>

uint32_t CVLANNeighbor(uint32_t address, uint32_t mask) {
    const uint32_t hosts = ~mask;
    const int prefix = __builtin_popcount(mask);
    if (prefix < 8 || prefix > 29 || (hosts & (hosts + 1)) != 0 ||
        (address & 0xffff0000) == 0xa9fe0000) return 0;
    const uint32_t first = (address & mask) + 2;
    const uint32_t last = (address | hosts) - 2;
    if (first <= address + 1 && address + 1 <= last) return address + 1;
    if (first <= address - 1 && address - 1 <= last) return address - 1;
    return 0;
}

static uint32_t NeighborOnLAN(void) {
    struct ifaddrs *list = NULL;
    if (getifaddrs(&list) != 0) return 0;
    const unsigned required = IFF_UP | IFF_RUNNING | IFF_BROADCAST;
    uint32_t fallback = 0;
    for (struct ifaddrs *entry = list; entry; entry = entry->ifa_next) {
        if ((entry->ifa_flags & required) != required ||
            (entry->ifa_flags & (IFF_LOOPBACK | IFF_POINTOPOINT)) ||
            !entry->ifa_addr || entry->ifa_addr->sa_family != AF_INET ||
            !entry->ifa_netmask || entry->ifa_netmask->sa_family != AF_INET) continue;
        const struct sockaddr_in *ip = (const struct sockaddr_in *)entry->ifa_addr;
        const struct sockaddr_in *mask = (const struct sockaddr_in *)entry->ifa_netmask;
        uint32_t neighbor = CVLANNeighbor(ntohl(ip->sin_addr.s_addr), ntohl(mask->sin_addr.s_addr));
        if (!neighbor) continue;
        if (entry->ifa_name && strncmp(entry->ifa_name, "en", 2) == 0) {
            fallback = neighbor;
            break;
        }
        if (!fallback) fallback = neighbor;
    }
    freeifaddrs(list);
    return fallback;
}

typedef void (*CVLANReport)(void *, uint8_t, const char *);
typedef void (*CVLANRelease)(void *);

@interface CVLANListener : NSObject
@property(nonatomic) void *context;
@property(nonatomic) CVLANRelease releaseContext;
@end

@implementation CVLANListener
- (void)dealloc {
    if (_releaseContext) _releaseContext(_context);
}
@end

void *CVLANStart(void *context, CVLANReport report, CVLANRelease releaseContext) {
    @autoreleasepool {
        CVLANListener *listener = [CVLANListener new];
        listener.context = context;
        listener.releaseContext = releaseContext;
        NSBundle *bundle = NSBundle.mainBundle;
        if (![bundle objectForInfoDictionaryKey:@"NSLocalNetworkUsageDescription"]) return NULL;
        uint32_t target = NeighborOnLAN();
        if (!target) return NULL;
        struct in_addr address = { .s_addr = htonl(target) };
        char host[INET_ADDRSTRLEN];
        if (!inet_ntop(AF_INET, &address, host, sizeof(host))) return NULL;
        nw_endpoint_t endpoint = nw_endpoint_create_host(host, "9");
        nw_parameters_t options = nw_parameters_create_secure_udp(
            NW_PARAMETERS_DISABLE_PROTOCOL, NW_PARAMETERS_DEFAULT_CONFIGURATION);
        if (!endpoint || !options) return NULL;
        nw_connection_t connection = nw_connection_create(endpoint, options);
        if (!connection) return NULL;
        NSString *name = [bundle objectForInfoDictionaryKey:@"CFBundleDisplayName"]
            ?: [bundle objectForInfoDictionaryKey:@"CFBundleName"] ?: @"Codevisor";
        nw_connection_set_path_changed_handler(connection, ^(nw_path_t path) {
            uint8_t state = 0;
            if (nw_path_get_status(path) == nw_path_status_satisfied) {
                state = 1;
            } else if (@available(macOS 11.0, *)) {
                if (nw_path_get_unsatisfied_reason(path) == nw_path_unsatisfied_reason_local_network_denied) {
                    state = 2;
                }
            }
            report(listener.context, state, name.UTF8String);
        });
        nw_connection_set_queue(connection, dispatch_queue_create("codevisor.lan.permission", DISPATCH_QUEUE_SERIAL));
        nw_connection_start(connection);
        return (__bridge_retained void *)connection;
    }
}

void CVLANStop(void *handle) {
    nw_connection_t connection = (__bridge_transfer nw_connection_t)handle;
    nw_connection_cancel(connection);
}
