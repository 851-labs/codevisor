#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

enum { CHUNK = 65536, READABLE = 1, WRITABLE = 4 };

// ConPTY needs synchronous pipes. Each direction has a single bounded slot and
// its own worker so a blocked paste can never keep the console from draining.
typedef struct {
  HANDLE pipe, thread, ready, requested;
  DWORD length, offset;
  BYTE bytes[CHUNK];
} Channel;

typedef struct {
  HPCON console;
  HANDLE job, process, wake, stop;
  Channel input, output;
} Terminal;

static DWORD WINAPI read_output(void *context) {
  Terminal *terminal = context;
  Channel *channel = &terminal->output;
  HANDLE waits[] = {terminal->stop, channel->requested};
  while (WaitForMultipleObjects(2, waits, FALSE, INFINITE) == WAIT_OBJECT_0 + 1) {
    channel->offset = 0;
    if (!ReadFile(channel->pipe, channel->bytes, CHUNK, &channel->length, NULL)) channel->length = 0;
    DWORD count = channel->length;
    SetEvent(channel->ready);
    if (!count) break;
  }
  return 0;
}

static DWORD WINAPI write_input(void *context) {
  Terminal *terminal = context;
  Channel *channel = &terminal->input;
  HANDLE waits[] = {terminal->stop, channel->requested};
  while (WaitForMultipleObjects(2, waits, FALSE, INFINITE) == WAIT_OBJECT_0 + 1) {
    DWORD offset = 0;
    while (offset < channel->length) {
      DWORD sent = 0;
      if (!WriteFile(channel->pipe, channel->bytes + offset, channel->length - offset, &sent, NULL) || !sent) {
        channel->length = 0;
        SetEvent(channel->ready);
        return 0;
      }
      offset += sent;
    }
    SetEvent(channel->ready);
  }
  return 0;
}

static BOOL start_channel(Terminal *terminal, Channel *channel, LPTHREAD_START_ROUTINE run) {
  BOOL reading = channel == &terminal->output;
  channel->length = CHUNK;
  channel->ready = CreateEventW(NULL, TRUE, !reading, NULL);
  channel->requested = CreateEventW(NULL, FALSE, reading, NULL);
  if (!channel->ready || !channel->requested) return FALSE;
  channel->thread = CreateThread(NULL, 0, run, terminal, 0, NULL);
  return channel->thread != NULL;
}

static void close_channel(Channel *channel) {
  if (channel->thread) {
    // A worker can be between the event wait and its blocking I/O.
    while (WaitForSingleObject(channel->thread, 10) == WAIT_TIMEOUT) CancelSynchronousIo(channel->thread);
    CloseHandle(channel->thread);
  }
  if (channel->ready) CloseHandle(channel->ready);
  if (channel->requested) CloseHandle(channel->requested);
  if (channel->pipe) CloseHandle(channel->pipe);
}

void codevisor_pty_close(Terminal *terminal) {
  if (terminal->job) CloseHandle(terminal->job);
  if (terminal->process) CloseHandle(terminal->process);
  if (terminal->stop) SetEvent(terminal->stop);
  close_channel(&terminal->input);
  close_channel(&terminal->output);
  if (terminal->console) ClosePseudoConsole(terminal->console);
  if (terminal->wake) CloseHandle(terminal->wake);
  if (terminal->stop) CloseHandle(terminal->stop);
  free(terminal);
}

static BOOL launch(Terminal *terminal, const WCHAR *folder, WCHAR *command, const WCHAR *env, DWORD *pid) {
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  terminal->job = CreateJobObjectW(NULL, NULL);
  if (!terminal->job || !SetInformationJobObject(terminal->job, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) return FALSE;

  SIZE_T size = 0;
  InitializeProcThreadAttributeList(NULL, 2, 0, &size);
  STARTUPINFOEXW start = {0};
  // Clear redirected parent streams so the child opens the pseudoconsole.
  start.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  start.StartupInfo.cb = sizeof(start);
  start.lpAttributeList = malloc(size);
  if (!start.lpAttributeList) return FALSE;
  BOOL launched = FALSE;
  if (InitializeProcThreadAttributeList(start.lpAttributeList, 2, 0, &size)) {
    PROCESS_INFORMATION info = {0};
    if (UpdateProcThreadAttribute(start.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
                                  terminal->console, sizeof(HPCON), NULL, NULL) &&
        UpdateProcThreadAttribute(start.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST,
                                  &terminal->job, sizeof(HANDLE), NULL, NULL) &&
        CreateProcessW(NULL, command, NULL, NULL, FALSE, EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
                       (void *)env, folder, &start.StartupInfo, &info)) {
      CloseHandle(info.hThread);
      terminal->process = info.hProcess;
      *pid = info.dwProcessId;
      launched = TRUE;
    }
    DeleteProcThreadAttributeList(start.lpAttributeList);
  }
  free(start.lpAttributeList);
  return launched;
}

uintptr_t codevisor_pty_open(const WCHAR *folder, size_t folder_len, WCHAR *command, size_t command_len,
                            const WCHAR *env, size_t env_len, uint32_t cols, uint32_t rows, DWORD *pid) {
  if (!folder_len || folder[folder_len - 1] || !command_len || command[command_len - 1] ||
      env_len < 2 || env[env_len - 2] || env[env_len - 1] || !cols || !rows || cols > SHRT_MAX || rows > SHRT_MAX) return 0;
  Terminal *terminal = calloc(1, sizeof(Terminal));
  if (!terminal) return 0;
  COORD size = {(SHORT)cols, (SHORT)rows};
  HANDLE input = NULL, output = NULL;
  terminal->stop = CreateEventW(NULL, TRUE, FALSE, NULL);
  terminal->wake = CreateEventW(NULL, FALSE, FALSE, NULL);
  BOOL started = terminal->stop && terminal->wake &&
    CreatePipe(&input, &terminal->input.pipe, NULL, 0) &&
    CreatePipe(&terminal->output.pipe, &output, NULL, 0) &&
    SUCCEEDED(CreatePseudoConsole(size, input, output, 0, &terminal->console)) &&
    start_channel(terminal, &terminal->output, read_output) &&
    start_channel(terminal, &terminal->input, write_input) &&
    launch(terminal, folder, command, env, pid);
  if (input) CloseHandle(input);
  if (output) CloseHandle(output);
  if (started) return (uintptr_t)terminal;
  codevisor_pty_close(terminal);
  return 0;
}

int32_t codevisor_pty_resize_console(Terminal *terminal, uint32_t cols, uint32_t rows) {
  if (!cols || !rows || cols > SHRT_MAX || rows > SHRT_MAX) return -1;
  COORD size = {(SHORT)cols, (SHORT)rows};
  return SUCCEEDED(ResizePseudoConsole(terminal->console, size)) ? 0 : -1;
}

void codevisor_pty_wake(Terminal *terminal) { SetEvent(terminal->wake); }

int32_t codevisor_pty_poll(Terminal *terminal, int32_t interest, int32_t timeout) {
  HANDLE waits[3] = {terminal->wake};
  DWORD count = 1;
  if (interest & READABLE) waits[count++] = terminal->output.ready;
  if (interest & WRITABLE) waits[count++] = terminal->input.ready;
  DWORD ready = WaitForMultipleObjects(count, waits, FALSE, (DWORD)timeout);
  if (ready == WAIT_FAILED) return -1;
  if (ready == WAIT_TIMEOUT || ready == WAIT_OBJECT_0) return 0;
  return waits[ready - WAIT_OBJECT_0] == terminal->output.ready ? READABLE : WRITABLE;
}

int32_t codevisor_pty_read(Terminal *terminal, BYTE *out, size_t capacity) {
  Channel *channel = &terminal->output;
  if (WaitForSingleObject(channel->ready, 0) != WAIT_OBJECT_0) return -1;
  DWORD count = channel->length - channel->offset;
  if (!count) return 0;
  if (count > capacity) count = (DWORD)capacity;
  memcpy(out, channel->bytes + channel->offset, count);
  channel->offset += count;
  if (channel->offset == channel->length) {
    ResetEvent(channel->ready);
    SetEvent(channel->requested);
  }
  return count;
}

int32_t codevisor_pty_write(Terminal *terminal, const BYTE *bytes, size_t length) {
  Channel *channel = &terminal->input;
  if (WaitForSingleObject(channel->ready, 0) != WAIT_OBJECT_0 || !channel->length) return -1;
  if (!length) return 0;
  ResetEvent(channel->ready);
  channel->length = length > CHUNK ? CHUNK : (DWORD)length;
  DWORD count = channel->length;
  memcpy(channel->bytes, bytes, count);
  SetEvent(channel->requested);
  return count;
}

int64_t codevisor_pty_wait(Terminal *terminal, int32_t timeout) {
  DWORD code = 0;
  if (WaitForSingleObject(terminal->process, (DWORD)timeout) != WAIT_OBJECT_0 || !GetExitCodeProcess(terminal->process, &code)) return -1;
  return code;
}

int32_t codevisor_pty_at_prompt(Terminal *terminal) {
  JOBOBJECT_BASIC_ACCOUNTING_INFORMATION info;
  return QueryInformationJobObject(terminal->job, JobObjectBasicAccountingInformation, &info, sizeof(info), NULL)
    && info.ActiveProcesses == 1;
}
