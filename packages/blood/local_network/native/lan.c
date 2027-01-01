#include <arpa/inet.h>
#include <errno.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <netinet/in.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

#define DISCARD_PORT 9
#define LONGEST_LINE 160

static int prefix_of(const struct sockaddr *mask) {
  if (mask == NULL) return 0;
  uint32_t bits = ntohl(((const struct sockaddr_in *)mask)->sin_addr.s_addr);
  int prefix = 0;
  while (bits & 0x80000000u) {
    prefix += 1;
    bits <<= 1;
  }
  return prefix;
}

uint64_t codevisor_lan_addresses(uint8_t *out, uint64_t room) {
  struct ifaddrs *all = NULL;
  if (getifaddrs(&all) != 0) return 0;
  uint64_t used = 0;
  for (struct ifaddrs *one = all; one != NULL; one = one->ifa_next) {
    if (one->ifa_addr == NULL || one->ifa_addr->sa_family != AF_INET) continue;
    if ((one->ifa_flags & IFF_LOOPBACK) != 0 || (one->ifa_flags & IFF_UP) == 0) continue;
    char address[INET_ADDRSTRLEN];
    char line[LONGEST_LINE];
    const struct sockaddr_in *known = (const struct sockaddr_in *)one->ifa_addr;
    if (inet_ntop(AF_INET, &known->sin_addr, address, sizeof address) == NULL) continue;
    int length = snprintf(line, sizeof line, "%s %s %d\n", one->ifa_name, address, prefix_of(one->ifa_netmask));
    if (length <= 0 || (uint64_t)length >= sizeof line || used + (uint64_t)length > room) continue;
    memcpy(out + used, line, (size_t)length);
    used += (uint64_t)length;
  }
  freeifaddrs(all);
  return used;
}

int32_t codevisor_lan_probe(uint32_t address) {
  int probe = socket(AF_INET, SOCK_DGRAM, 0);
  if (probe < 0) return errno;
  struct sockaddr_in target;
  memset(&target, 0, sizeof target);
  target.sin_family = AF_INET;
  target.sin_port = htons(DISCARD_PORT);
  target.sin_addr.s_addr = htonl(address);
  uint8_t nothing = 0;
  int32_t failure = 0;
  if (sendto(probe, &nothing, 1, 0, (struct sockaddr *)&target, sizeof target) < 0) failure = errno;
  close(probe);
  return failure;
}
