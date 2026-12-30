"""Process locks for private local jobs. Closing the handle releases the lock."""
import errno
import os
import time


def lock_job(handle, *, wait=False):
    if os.name != 'nt':
        import fcntl
        fcntl.flock(handle, fcntl.LOCK_EX if wait else fcntl.LOCK_EX | fcntl.LOCK_NB)
        return

    import msvcrt
    # All callers lock byte zero, including on empty files. The CRT's blocking
    # mode gives up after ten attempts, shorter than a normal provider call.
    handle.seek(0)
    while True:
        try:
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            return
        except OSError as error:
            if error.errno != errno.EACCES:
                raise
            if not wait:
                raise BlockingIOError(errno.EAGAIN, 'Job already locked') from error
            time.sleep(0.05)
