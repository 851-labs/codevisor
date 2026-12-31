#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <userenv.h>
#include <stdint.h>
#include <stdio.h>
#include <wchar.h>

static BOOL copy_stream(DWORD id, HANDLE *copy) {
  HANDLE self = GetCurrentProcess();
  return DuplicateHandle(self, GetStdHandle(id), self, copy, 0, TRUE, DUPLICATE_SAME_ACCESS);
}

int32_t codevisor_sandbox_launch(void) {
  int32_t result = 1;
  wchar_t program[32768];
  DWORD count = GetModuleFileNameW(NULL, program, ARRAYSIZE(program));
  if (!count || count >= ARRAYSIZE(program)) return 1;
  wchar_t *file = wcsrchr(program, L'\\');
  if (!file) return 1;
  size_t available = ARRAYSIZE(program) - (size_t)(++file - program);
  if (available < ARRAYSIZE(L"codevisor-sandbox.exe")) return 1;
  wcscpy_s(file, available, L"codevisor-sandbox.exe");
  wchar_t windows[MAX_PATH];
  wchar_t local[32768];
  wchar_t env[32768] = {0};
  UINT root_length = GetSystemWindowsDirectoryW(windows, ARRAYSIZE(windows));
  DWORD local_length = GetEnvironmentVariableW(L"LOCALAPPDATA", local, ARRAYSIZE(local));
  if (!root_length || root_length >= ARRAYSIZE(windows) || !local_length ||
      local_length + root_length + 32 >= ARRAYSIZE(env)) return 1;
  int end = swprintf_s(env, ARRAYSIZE(env), L"LOCALAPPDATA=%ls", local);
  if (end < 0 || swprintf_s(env + end + 1, ARRAYSIZE(env) - end - 1, L"SystemRoot=%ls", windows) < 0) return 1;
  SECURITY_CAPABILITIES caps = {0};
  wchar_t name[64];
  swprintf_s(name, ARRAYSIZE(name), L"Codevisor.Script.%lu.%llu", GetCurrentProcessId(), GetTickCount64());
  if (FAILED(CreateAppContainerProfile(name, name, name, NULL, 0, &caps.AppContainerSid))) return 1;

  HANDLE streams[3] = {0};
  STARTUPINFOEXW startup = {0};
  PROCESS_INFORMATION process = {0};
  SIZE_T bytes = 0;
  BOOL ready = FALSE;
  wchar_t command[] = L"codevisor-sandbox";
  DWORD status = 1;
  HANDLE job = CreateJobObjectW(NULL, NULL);
  if (!job) goto done;
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_ACTIVE_PROCESS |
    JOB_OBJECT_LIMIT_PROCESS_MEMORY | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  limits.BasicLimitInformation.ActiveProcessLimit = 1;
  limits.ProcessMemoryLimit = 512ull * 1024 * 1024;
  if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) goto done;
  InitializeProcThreadAttributeList(NULL, 4, 0, &bytes);
  startup.lpAttributeList = HeapAlloc(GetProcessHeap(), 0, bytes);
  if (!startup.lpAttributeList) goto done;
  ready = InitializeProcThreadAttributeList(startup.lpAttributeList, 4, 0, &bytes);
  if (!ready || !copy_stream(STD_INPUT_HANDLE, &streams[0]) ||
      !copy_stream(STD_OUTPUT_HANDLE, &streams[1]) ||
      !copy_stream(STD_ERROR_HANDLE, &streams[2])) goto done;
  if (!UpdateProcThreadAttribute(startup.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
      &caps, sizeof(caps), NULL, NULL) ||
      !UpdateProcThreadAttribute(startup.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
      streams, sizeof(streams), NULL, NULL)) goto done;
  if (!UpdateProcThreadAttribute(startup.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST, &job, sizeof(job), NULL, NULL)) goto done;
  DWORD64 policy = PROCESS_CREATION_MITIGATION_POLICY_WIN32K_SYSTEM_CALL_DISABLE_ALWAYS_ON |
    PROCESS_CREATION_MITIGATION_POLICY_PROHIBIT_DYNAMIC_CODE_ALWAYS_ON;
  if (!UpdateProcThreadAttribute(startup.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_MITIGATION_POLICY,
      &policy, sizeof(policy), NULL, NULL)) goto done;
  startup.StartupInfo.cb = sizeof(startup);
  startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  startup.StartupInfo.hStdInput = streams[0];
  startup.StartupInfo.hStdOutput = streams[1];
  startup.StartupInfo.hStdError = streams[2];
  if (!CreateProcessW(program, command, NULL, NULL, TRUE, EXTENDED_STARTUPINFO_PRESENT |
      CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW, env, windows, &startup.StartupInfo, &process)) goto done;
  CloseHandle(process.hThread);
  if (WaitForSingleObject(process.hProcess, INFINITE) == WAIT_OBJECT_0 &&
      GetExitCodeProcess(process.hProcess, &status) && status == 0) result = 0;
  CloseHandle(process.hProcess);
done:
  for (int i = 0; i < 3; i++) if (streams[i]) CloseHandle(streams[i]);
  if (ready) DeleteProcThreadAttributeList(startup.lpAttributeList);
  if (startup.lpAttributeList) HeapFree(GetProcessHeap(), 0, startup.lpAttributeList);
  if (job) CloseHandle(job);
  DeleteAppContainerProfile(name);
  FreeSid(caps.AppContainerSid);
  return result;
}
