#!/usr/bin/env python3
"""Supervise unshare and terminate it if the launching shell dies (Linux only).

The monitor stays outside the user namespace: PR_SET_PDEATHSIG may be cleared
by credential changes during unshare, so execing unshare directly is unsafe.
"""
import ctypes
import os
import signal
import subprocess
import sys
import time

if len(sys.argv) < 2:
    raise SystemExit('expected a command')
parent = os.getppid()
if parent == 1:
    raise SystemExit('parent already exited')
child = None
stopped_at = None

def stop(_signal, _frame):
    global stopped_at
    if stopped_at is None:
        stopped_at = time.monotonic()
        print('Stopping isolated namespace after parent exit or signal.', flush=True)
    if child is not None and child.poll() is None:
        try:
            child.terminate()
        except ProcessLookupError:
            pass

signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)
libc = ctypes.CDLL(None, use_errno=True)
if libc.prctl(1, signal.SIGTERM, 0, 0, 0) != 0:  # PR_SET_PDEATHSIG
    code = ctypes.get_errno()
    raise OSError(code, os.strerror(code))
if os.getppid() != parent:
    raise SystemExit('parent exited during setup')
child = subprocess.Popen(sys.argv[1:])
if stopped_at is not None:
    stop(signal.SIGTERM, None)
while True:
    # Some container/sandbox configurations can suppress or clear the parent
    # death signal. Poll as well, rather than relying solely on prctl delivery.
    if os.getppid() != parent:
        stop(signal.SIGTERM, None)
    try:
        code = child.wait(timeout=0.5)
        break
    except subprocess.TimeoutExpired:
        if stopped_at is not None and time.monotonic() - stopped_at > 3:
            child.kill()
if stopped_at is not None:
    raise SystemExit(143)
raise SystemExit(code if code >= 0 else 128 - code)
