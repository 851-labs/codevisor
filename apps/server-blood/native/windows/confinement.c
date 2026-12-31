#include "../confinement.h"
#include <windows.h>

static bool inside_container(void) {
  HANDLE token;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return false;
  DWORD inside = 0, size;
  BOOL queried = GetTokenInformation(token, TokenIsAppContainer, &inside, sizeof(inside), &size);
  CloseHandle(token);
  return queried && inside;
}

bool confine_process(void) {
  if (!inside_container()) return false;
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
  const DWORD required = JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_PROCESS_MEMORY |
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!QueryInformationJobObject(NULL, JobObjectExtendedLimitInformation, &limits, sizeof(limits), NULL) ||
      (limits.BasicLimitInformation.LimitFlags & required) != required ||
      limits.BasicLimitInformation.ActiveProcessLimit != 1 ||
      limits.ProcessMemoryLimit > 512ull * 1024 * 1024) return false;
  PROCESS_MITIGATION_SYSTEM_CALL_DISABLE_POLICY ui = {0};
  PROCESS_MITIGATION_DYNAMIC_CODE_POLICY code = {0};
  return GetProcessMitigationPolicy(GetCurrentProcess(), ProcessSystemCallDisablePolicy, &ui, sizeof(ui)) &&
         ui.DisallowWin32kSystemCalls &&
         GetProcessMitigationPolicy(GetCurrentProcess(), ProcessDynamicCodePolicy, &code, sizeof(code)) &&
         code.ProhibitDynamicCode && !code.AllowThreadOptOut;
}
