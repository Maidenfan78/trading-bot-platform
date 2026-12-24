import * as fs from 'fs';

const LOCK_STALE_MS = 30000;
const LOCK_POLL_MS = 40;

/** Synchronous sleep, so the lock poll doesn't yield the file to a racing process. */
function sleepSync(ms: number): void {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    // busy-wait; the waits here are tens of milliseconds
  }
}

/**
 * Run `fn` while holding an exclusive lock on `lockFile`. Synchronous, so `fn`
 * must not await. Returns false if the lock could not be taken in time.
 *
 * Several bots share one events file and each save is a read-modify-write
 * (merge with disk, then rename over it). Without a lock two bots that finish
 * in the same second both read the same disk state and the second rename wins,
 * so the first bot's events vanish - no corruption, just silent loss. Observed
 * 2026-10-24: tdfi's 08:24Z cycle left no events while tcf2's identical-second
 * cycle left five.
 *
 * Steals a lock older than LOCK_STALE_MS, so a bot killed mid-save cannot
 * block the journal forever.
 */
export function withLock(lockFile: string, timeoutMs: number, fn: () => void): boolean {
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    try {
      const fd = fs.openSync(lockFile, 'wx'); // O_CREAT | O_EXCL - atomic
      try {
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
      } finally {
        fs.closeSync(fd);
      }
      break; // acquired
    } catch (error) {
      if ((error as { code?: string }).code !== 'EEXIST') throw error;
      try {
        const st = fs.statSync(lockFile);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          fs.unlinkSync(lockFile);
          continue; // stale holder - retry immediately
        }
      } catch {
        continue; // lock vanished between calls - retry
      }
      if (Date.now() >= deadline) return false;
      sleepSync(LOCK_POLL_MS);
    }
  }

  try {
    fn();
    return true;
  } finally {
    try {
      fs.unlinkSync(lockFile);
    } catch {
      // already gone - fine
    }
  }
}
