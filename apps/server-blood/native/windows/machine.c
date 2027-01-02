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

uint64_t codevisor_machine_own_disk_bytes(void) {
  IO_COUNTERS spent;
  return GetProcessIoCounters(GetCurrentProcess(), &spent) ? spent.ReadTransferCount + spent.WriteTransferCount : 0;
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

static void *listeners(ULONG family) {
  ULONG size = 0;
  void *table = NULL;
  while (GetExtendedTcpTable(table, &size, FALSE, family, TCP_TABLE_OWNER_PID_LISTENER, 0) != NO_ERROR) {
    free(table);
    table = size ? calloc(1, size) : NULL;
    if (!table) return NULL;
  }
  return table;
}

int32_t codevisor_machine_has_listener(uint32_t port) {
  const DWORD wanted = htons((uint16_t)port);
  MIB_TCPTABLE_OWNER_PID *four = listeners(AF_INET);
  MIB_TCP6TABLE_OWNER_PID *six = listeners(AF_INET6);
  int32_t found = 0;
  for (DWORD i = 0; four && i < four->dwNumEntries; i++) found |= four->table[i].dwLocalPort == wanted;
  for (DWORD i = 0; six && i < six->dwNumEntries; i++) found |= six->table[i].dwLocalPort == wanted;
  free(four);
  free(six);
  return found;
}

uint64_t codevisor_machine_model(uint8_t *out, size_t room) {
  WCHAR name[256];
  DWORD size = sizeof(name);
  if (RegGetValueW(HKEY_LOCAL_MACHINE, L"HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0",
      L"ProcessorNameString", RRF_RT_REG_SZ, NULL, name, &size) != ERROR_SUCCESS || !room) return 0;
  return WideCharToMultiByte(CP_UTF8, 0, name, (int)wcslen(name), (char *)out, (int)room, NULL, NULL);
}

uint64_t codevisor_machine_computer(uint8_t *out, size_t room) {
  WCHAR id[128];
  DWORD size = sizeof(id);
  if (RegGetValueW(HKEY_LOCAL_MACHINE, L"SOFTWARE\\Microsoft\\Cryptography", L"MachineGuid",
      RRF_RT_REG_SZ | RRF_SUBKEY_WOW6464KEY, NULL, id, &size) != ERROR_SUCCESS || !room) return 0;
  return WideCharToMultiByte(CP_UTF8, 0, id, (int)wcslen(id), (char *)out, (int)room, NULL, NULL);
}

NTSYSAPI NTSTATUS NTAPI RtlGetVersion(PRTL_OSVERSIONINFOW);

uint64_t codevisor_machine_release(uint8_t *out, size_t room) {
  RTL_OSVERSIONINFOW version = { sizeof(version) };
  if (RtlGetVersion(&version) != 0) return 0;
  int n = snprintf((char *)out, room, "%lu.%lu.%lu", version.dwMajorVersion,
                   version.dwMinorVersion, version.dwBuildNumber);
  return n > 0 && (size_t)n < room ? n : 0;
}
