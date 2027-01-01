#include <winsock2.h>
#include <ws2tcpip.h>
#include <iphlpapi.h>
#include <winternl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

uint64_t codevisor_lan_addresses(uint8_t *out, uint64_t room) {
  ULONG size = 15000;
  ULONG flags = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;
  IP_ADAPTER_ADDRESSES *all = NULL;
  ULONG result = ERROR_BUFFER_OVERFLOW;
  for (int i = 0; i < 3 && result == ERROR_BUFFER_OVERFLOW; ++i) {
    free(all);
    all = malloc(size);
    if (!all) return 0;
    result = GetAdaptersAddresses(AF_INET, flags, NULL, all, &size);
  }
  size_t used = 0;
  for (IP_ADAPTER_ADDRESSES *a = result == NO_ERROR ? all : NULL; a; a = a->Next) {
    if (a->IfType == IF_TYPE_SOFTWARE_LOOPBACK || a->OperStatus != IfOperStatusUp) continue;
    for (IP_ADAPTER_UNICAST_ADDRESS *u = a->FirstUnicastAddress; u; u = u->Next) {
      SOCKADDR_IN *v4 = (SOCKADDR_IN *)u->Address.lpSockaddr;
      char address[INET_ADDRSTRLEN];
      if (!v4 || v4->sin_family != AF_INET || u->OnLinkPrefixLength > 32) continue;
      if (!InetNtopA(AF_INET, &v4->sin_addr, address, sizeof(address))) continue;
      int n = snprintf((char *)out + used, room - used, "%s %s %u\n",
                       a->AdapterName, address, u->OnLinkPrefixLength);
      if (n > 0 && (size_t)n < room - used) used += n;
    }
  }
  free(all);
  return used;
}

int32_t codevisor_lan_probe(uint32_t address) {
  (void)address;
  return 0;
}
