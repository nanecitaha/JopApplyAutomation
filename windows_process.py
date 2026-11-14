"""Windows process handling for the launcher. Imported only on Windows."""

import ctypes as ct
from ctypes import wintypes as win

kernel = ct.WinDLL('kernel32', use_last_error=True)


def bind(name, result, *arguments):
    function = getattr(kernel, name)
    function.restype = result
    function.argtypes = arguments
    return function


open_process = bind('OpenProcess', win.HANDLE, win.DWORD, win.BOOL, win.DWORD)
close_handle = bind('CloseHandle', win.BOOL, win.HANDLE)
wait = bind('WaitForSingleObject', win.DWORD, win.HANDLE, win.DWORD)
create_job = bind('CreateJobObjectW', win.HANDLE, ct.c_void_p, win.LPCWSTR)
set_job_info = bind('SetInformationJobObject', win.BOOL, win.HANDLE, ct.c_int, ct.c_void_p, win.DWORD)
assign = bind('AssignProcessToJobObject', win.BOOL, win.HANDLE, win.HANDLE)
process_times = bind('GetProcessTimes', win.BOOL, win.HANDLE, *[ct.POINTER(win.FILETIME)] * 4)

SYNCHRONIZE = 0x00100000
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
PROCESS_TERMINATE = 0x0001
PROCESS_SET_QUOTA = 0x0100
ERROR_ACCESS_DENIED = 5
WAIT_TIMEOUT = 258
EXTENDED_LIMIT_INFORMATION = 9
KILL_ON_JOB_CLOSE = 0x2000


class BasicLimits(ct.Structure):
    _fields_ = [('process_time', ct.c_longlong), ('job_time', ct.c_longlong),
                ('flags', win.DWORD), ('minimum_working_set', ct.c_size_t),
                ('maximum_working_set', ct.c_size_t), ('active_process_limit', win.DWORD),
                ('affinity', ct.c_size_t), ('priority_class', win.DWORD),
                ('scheduling_class', win.DWORD)]


class ExtendedLimits(ct.Structure):
    _fields_ = [('basic', BasicLimits), ('io_counters', ct.c_ulonglong * 6),
                ('process_memory_limit', ct.c_size_t), ('job_memory_limit', ct.c_size_t),
                ('peak_process_memory', ct.c_size_t), ('peak_job_memory', ct.c_size_t)]


def pid_alive(pid):
    if not isinstance(pid, int) or not 0 < pid <= 0xffffffff:
        return False
    handle = open_process(SYNCHRONIZE, False, pid)
    if not handle:
        return ct.get_last_error() == ERROR_ACCESS_DENIED
    try:
        return wait(handle, 0) == WAIT_TIMEOUT
    finally:
        close_handle(handle)


def process_started(pid):
    """When Windows created the process. A later process that is given the same number has a different time.
    None if the process is gone or can't be read, which then never matches a recorded time."""
    if not isinstance(pid, int) or not 0 < pid <= 0xffffffff:
        return None
    handle = open_process(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return None
    try:
        created, exited, in_kernel, in_user = win.FILETIME(), win.FILETIME(), win.FILETIME(), win.FILETIME()
        if not process_times(handle, ct.byref(created), ct.byref(exited), ct.byref(in_kernel), ct.byref(in_user)):
            return None
        return (created.dwHighDateTime << 32) | created.dwLowDateTime
    finally:
        close_handle(handle)


class Job:
    """Close the handle to stop a service and all its children, even if the launcher exits abruptly."""

    def __init__(self):
        self.handle = create_job(None, None)
        if not self.handle:
            raise ct.WinError(ct.get_last_error())
        limits = ExtendedLimits()
        limits.basic.flags = KILL_ON_JOB_CLOSE
        if not set_job_info(self.handle, EXTENDED_LIMIT_INFORMATION, ct.byref(limits), ct.sizeof(limits)):
            error = ct.WinError(ct.get_last_error())
            self.close()
            raise error

    def add(self, pid):
        process = open_process(PROCESS_TERMINATE | PROCESS_SET_QUOTA, False, pid)
        if not process:
            raise ct.WinError(ct.get_last_error())
        try:
            if not assign(self.handle, process):
                raise ct.WinError(ct.get_last_error())
        finally:
            close_handle(process)

    def close(self):
        if self.handle:
            close_handle(self.handle)
            self.handle = None
