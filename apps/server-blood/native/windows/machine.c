#include <winsock2.h>
#include <ws2tcpip.h>
#include <iphlpapi.h>
#include <winternl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

static uint64_t ticks(FILETIME time) {
  return ((uint64_t)time.dwHighDateTime << 32) | time.dwLowDateTime;
}

int32_t codevisor_machine_ticks(uint64_t *out, size_t count) {
  FILETIME idle, kernel, user;
  if (count < 2 || !GetSystemTimes(&idle, &kernel, &user)) return -1;
  out[0] = ticks(idle);
  out[1] = ticks(kernel) + ticks(user);
  return 0;
}

uint64_t codevisor_machine_memory(void) {
  MEMORYSTATUSEX state = { sizeof(state) };
  return GlobalMemoryStatusEx(&state) ? state.ullTotalPhys : 0;
}

uint64_t codevisor_machine_available(void) {
  MEMORYSTATUSEX state = { sizeof(state) };
  return GlobalMemoryStatusEx(&state) ? state.ullAvailPhys : 0;
}

uint64_t codevisor_machine_uptime(void) { return GetTickCount64() / 1000; }

uint64_t codevisor_machine_cores(void) { return GetActiveProcessorCount(ALL_PROCESSOR_GROUPS); }

uint64_t codevisor_machine_model(uint8_t *out, size_t room) {
  WCHAR name[256];
  DWORD size = sizeof(name);
  if (RegGetValueW(HKEY_LOCAL_MACHINE, L"HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0",
      L"ProcessorNameString", RRF_RT_REG_SZ, NULL, name, &size) != ERROR_SUCCESS || !room) return 0;
  return WideCharToMultiByte(CP_UTF8, 0, name, (int)wcslen(name), (char *)out, (int)room, NULL, NULL);
}

NTSYSAPI NTSTATUS NTAPI RtlGetVersion(PRTL_OSVERSIONINFOW);

uint64_t codevisor_machine_release(uint8_t *out, size_t room) {
  RTL_OSVERSIONINFOW version = { sizeof(version) };
  if (RtlGetVersion(&version) != 0) return 0;
  int n = snprintf((char *)out, room, "%lu.%lu.%lu", version.dwMajorVersion,
                   version.dwMinorVersion, version.dwBuildNumber);
  return n > 0 && (size_t)n < room ? n : 0;
}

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
