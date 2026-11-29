/**
 * Symlink-safe, owner-only disk cache helpers for partner responses (`.cache/<name>/`).
 *
 * - Every read, write, rename, and prune re-validates the entire cache directory chain
 *   (`.cache` and `.cache/<name>`) via `lstat` (no symlinks) and `realpath` containment inside
 *   `rootDir`, plus directory `(dev, ino)` continuity.
 * - Entries are opened once with `O_NOFOLLOW` and verified with `fstat` (`isFile()` + owner uid).
 * - Writes go to an exclusive temp file (`O_CREAT | O_EXCL | O_NOFOLLOW`, mode 0600) and are
 *   renamed into place only after re-validating the directory and target.
 * - Housekeeping iterates an opened directory handle (`fs.opendirSync`) and verifies `lstat`
 *   (regular owned file, unchanged dev/ino, matching pattern) + unchanged parent realpath
 *   immediately before every `unlink`.
 */
import fs from 'node:fs';
import path from 'node:path';

export type SafeCache = {
  dir: string;
  read(fileName: string): Buffer | null;
  write(fileName: string, data: string | Buffer): void;
  prune(): void;
};

export type OpenedRegularFile = {
  fd: number;
  size: number;
};

const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const SAFE_CACHE_NAME_PATTERN = /^[a-z0-9_-]+$/i;

function isOwnedByCurrentUser(st: fs.Stats): boolean {
  if (process.platform === 'win32' || typeof process.getuid !== 'function') return true;
  return st.uid === process.getuid();
}

function isRealDirectory(p: string): boolean {
  try {
    const st = fs.lstatSync(p);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

/** True only for a regular file (not a symlink) whose real path stays inside `baseDir`. */
export function isContainedRegularFile(full: string, baseDir: string): boolean {
  try {
    if (!isRealDirectory(baseDir)) return false;
    const st = fs.lstatSync(full);
    if (!st.isFile() || st.isSymbolicLink()) return false;
    const realBase = fs.realpathSync(baseDir);
    return fs.realpathSync(full).startsWith(realBase + path.sep);
  } catch {
    return false;
  }
}

/**
 * Single-open TOCTOU-safe file opener: opens the file ONCE with `O_RDONLY | O_NOFOLLOW`,
 * verifies `fstatSync(fd).isFile()`, verifies `lstatSync` is not a symlink and matches the
 * opened `(dev, ino)`, and optionally verifies realpath containment inside `baseDir`.
 * Caller owns the returned `fd` and must close it (or hand it to an `autoClose` stream).
 */
export function openRegularFileSafe(full: string, baseDir?: string): OpenedRegularFile | null {
  let fd: number | null = null;
  try {
    if (baseDir && !isRealDirectory(baseDir)) return null;
    fd = fs.openSync(full, fs.constants.O_RDONLY | O_NOFOLLOW);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) {
      fs.closeSync(fd);
      return null;
    }
    const lstat = fs.lstatSync(full);
    if (!lstat.isFile() || lstat.isSymbolicLink() || lstat.dev !== st.dev || lstat.ino !== st.ino) {
      fs.closeSync(fd);
      return null;
    }
    if (baseDir) {
      const realBase = fs.realpathSync(baseDir);
      const realFull = fs.realpathSync(full);
      if (!realFull.startsWith(realBase + path.sep)) {
        fs.closeSync(fd);
        return null;
      }
    }
    const opened: OpenedRegularFile = { fd, size: st.size };
    fd = null;
    return opened;
  } catch {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
    return null;
  }
}

/**
 * TOCTOU-safe synchronous file reader backed by a single `O_NOFOLLOW` open + `fstatSync`.
 */
export function readRegularFileSafe(full: string, baseDir?: string): Buffer | null {
  const opened = openRegularFileSafe(full, baseDir);
  if (!opened) return null;
  try {
    return fs.readFileSync(opened.fd);
  } catch {
    return null;
  } finally {
    try {
      fs.closeSync(opened.fd);
    } catch {
      // ignore close error
    }
  }
}

/**
 * TOCTOU-safe async file reader: opens ONCE with `O_RDONLY | O_NOFOLLOW`, checks `fh.stat().isFile()`,
 * verifies `lstat` continuity and optional `baseDir` realpath containment, and reads from `fh`.
 */
export async function readRegularFileSafeAsync(
  full: string,
  baseDir?: string,
): Promise<Buffer | null> {
  let fh: fs.promises.FileHandle | null = null;
  try {
    if (baseDir) {
      const baseStat = await fs.promises.lstat(baseDir);
      if (!baseStat.isDirectory() || baseStat.isSymbolicLink()) return null;
    }
    fh = await fs.promises.open(full, fs.constants.O_RDONLY | O_NOFOLLOW);
    const st = await fh.stat();
    if (!st.isFile()) return null;
    const lstat = await fs.promises.lstat(full);
    if (!lstat.isFile() || lstat.isSymbolicLink() || lstat.dev !== st.dev || lstat.ino !== st.ino) {
      return null;
    }
    if (baseDir) {
      const [realBase, realFull] = await Promise.all([
        fs.promises.realpath(baseDir),
        fs.promises.realpath(full),
      ]);
      if (!realFull.startsWith(realBase + path.sep)) return null;
    }
    return await fh.readFile();
  } catch {
    return null;
  } finally {
    if (fh) {
      try {
        await fh.close();
      } catch {
        // ignore close error
      }
    }
  }
}

function enforceOwnerOnlyDirMode(p: string): void {
  if (process.platform === 'win32') return;
  try {
    fs.chmodSync(p, 0o700);
  } catch {
    // ignore on filesystems that don't support POSIX modes
  }
}

type VerifiedCacheDir = {
  realRoot: string;
  realParent: string;
  realDir: string;
  dirDev: number;
  dirIno: number;
};

/**
 * Re-validates the cache directory chain (`rootDir` -> `.cache` -> `.cache/<name>`) on EVERY
 * operation: neither `.cache` nor `.cache/<name>` may be a symlink, both must be real directories
 * owned by the current user, and their canonical realpaths must stay inside `realpath(rootDir)`.
 */
function verifyCacheDir(
  rootDir: string,
  parent: string,
  dir: string,
  name: string,
): VerifiedCacheDir | null {
  try {
    if (!SAFE_CACHE_NAME_PATTERN.test(name)) return null;
    const realRoot = fs.realpathSync(rootDir);

    const parentLstat = fs.lstatSync(parent);
    if (
      !parentLstat.isDirectory() ||
      parentLstat.isSymbolicLink() ||
      !isOwnedByCurrentUser(parentLstat)
    ) {
      return null;
    }
    const realParent = fs.realpathSync(parent);
    if (realParent !== path.join(realRoot, '.cache')) return null;

    const dirLstat = fs.lstatSync(dir);
    if (!dirLstat.isDirectory() || dirLstat.isSymbolicLink() || !isOwnedByCurrentUser(dirLstat)) {
      return null;
    }
    const realDir = fs.realpathSync(dir);
    if (realDir !== path.join(realParent, name)) return null;
    if (!realDir.startsWith(realParent + path.sep)) return null;

    return {
      realRoot,
      realParent,
      realDir,
      dirDev: dirLstat.dev,
      dirIno: dirLstat.ino,
    };
  } catch {
    return null;
  }
}

function sameVerifiedDir(a: VerifiedCacheDir, b: VerifiedCacheDir | null): b is VerifiedCacheDir {
  return (
    b !== null &&
    a.realRoot === b.realRoot &&
    a.realParent === b.realParent &&
    a.realDir === b.realDir &&
    a.dirDev === b.dirDev &&
    a.dirIno === b.dirIno
  );
}

/**
 * Opens (and creates) `.cache/<name>` under `rootDir`. Returns null when the cache path is a
 * symlink or not a directory — callers then simply skip caching.
 * Every subsequent `read()`, `write()`, and `prune()` re-validates the directory chain.
 */
export function openSafeCache(
  name: string,
  options: { entryPattern: RegExp; maxEntries: number; rootDir?: string },
): SafeCache | null {
  if (!SAFE_CACHE_NAME_PATTERN.test(name)) return null;
  const rootDir = options.rootDir ?? process.cwd();
  const parent = path.resolve(rootDir, '.cache');
  const dir = path.resolve(parent, name);
  try {
    if (fs.existsSync(parent) && !isRealDirectory(parent)) return null;
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    if (!isRealDirectory(parent)) return null;
    if (fs.existsSync(dir) && !isRealDirectory(dir)) return null;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    return null;
  }
  const initial = verifyCacheDir(rootDir, parent, dir, name);
  if (!initial) return null;
  enforceOwnerOnlyDirMode(initial.realParent);
  enforceOwnerOnlyDirMode(initial.realDir);

  const isAllowedEntryName = (fileName: string): boolean =>
    fileName.length > 0 &&
    path.basename(fileName) === fileName &&
    options.entryPattern.test(fileName);

  /**
   * Unlinks a single file inside the verified cache directory ONLY after re-verifying:
   *  1. The cache directory chain has not been swapped (same realDir, dev, ino).
   *  2. The entry's parent realpath still equals `expectedDir.realDir`.
   *  3. `lstat` on the entry itself is a regular file owned by us (never a symlink) and
   *     matches the previously opened `(dev, ino)` when provided.
   */
  const safeUnlinkEntry = (
    expectedDir: VerifiedCacheDir,
    entryName: string,
    expectedIdentity?: { dev: number; ino: number },
    nameGuard: (n: string) => boolean = isAllowedEntryName,
  ): boolean => {
    if (!entryName || path.basename(entryName) !== entryName || !nameGuard(entryName)) return false;
    const current = verifyCacheDir(rootDir, parent, dir, name);
    if (!sameVerifiedDir(expectedDir, current)) return false;

    const full = path.join(current.realDir, entryName);
    try {
      if (fs.realpathSync(path.dirname(full)) !== current.realDir) return false;
      const st = fs.lstatSync(full);
      if (!st.isFile() || st.isSymbolicLink() || !isOwnedByCurrentUser(st)) return false;
      if (
        expectedIdentity &&
        (st.dev !== expectedIdentity.dev || st.ino !== expectedIdentity.ino)
      ) {
        return false;
      }
      fs.unlinkSync(full);
      return true;
    } catch {
      return false;
    }
  };

  const prune = (): void => {
    const v = verifyCacheDir(rootDir, parent, dir, name);
    if (!v) return;
    let dirHandle: fs.Dir | null = null;
    try {
      dirHandle = fs.opendirSync(v.realDir);
      const entries: { name: string; mtimeMs: number; dev: number; ino: number }[] = [];
      for (;;) {
        const d = dirHandle.readSync();
        if (!d) break;
        if (d.isSymbolicLink() || !d.isFile() || !isAllowedEntryName(d.name)) continue;
        const full = path.join(v.realDir, d.name);
        let fd: number | null = null;
        try {
          fd = fs.openSync(full, fs.constants.O_RDONLY | O_NOFOLLOW);
          const st = fs.fstatSync(fd);
          if (st.isFile() && isOwnedByCurrentUser(st)) {
            entries.push({ name: d.name, mtimeMs: st.mtimeMs, dev: st.dev, ino: st.ino });
          }
        } catch {
          // skip unreadable or symlinked entries
        } finally {
          if (fd !== null) {
            try {
              fs.closeSync(fd);
            } catch {
              // ignore
            }
          }
        }
      }
      dirHandle.closeSync();
      dirHandle = null;

      entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
      const excess = entries.slice(0, Math.max(0, entries.length - options.maxEntries));
      for (const e of excess) {
        safeUnlinkEntry(v, e.name, { dev: e.dev, ino: e.ino }, isAllowedEntryName);
      }
    } catch {
      // Non-critical cache housekeeping
    } finally {
      if (dirHandle) {
        try {
          dirHandle.closeSync();
        } catch {
          // ignore
        }
      }
    }
  };

  return {
    dir: initial.realDir,
    prune,
    read(fileName) {
      if (!isAllowedEntryName(fileName)) return null;
      const v = verifyCacheDir(rootDir, parent, dir, name);
      if (!v) return null;
      const full = path.join(v.realDir, fileName);
      const opened = openRegularFileSafe(full, v.realDir);
      if (!opened) return null;
      try {
        const st = fs.fstatSync(opened.fd);
        if (!st.isFile() || !isOwnedByCurrentUser(st)) return null;
        // Confirm the cache directory was not swapped mid-open
        if (!sameVerifiedDir(v, verifyCacheDir(rootDir, parent, dir, name))) return null;
        return fs.readFileSync(opened.fd);
      } catch {
        return null;
      } finally {
        try {
          fs.closeSync(opened.fd);
        } catch {
          // ignore
        }
      }
    },
    write(fileName, data) {
      if (!isAllowedEntryName(fileName)) return;
      const vStart = verifyCacheDir(rootDir, parent, dir, name);
      if (!vStart) return;
      prune();
      const vWrite = verifyCacheDir(rootDir, parent, dir, name);
      if (!sameVerifiedDir(vStart, vWrite)) return;

      const tmpName = `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}-${fileName}`;
      const tmpFull = path.join(vWrite.realDir, tmpName);
      const targetFull = path.join(vWrite.realDir, fileName);
      let fd: number | null = null;
      let tmpIdentity: { dev: number; ino: number } | undefined;
      try {
        fd = fs.openSync(
          tmpFull,
          fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW,
          0o600,
        );
        const tmpStat = fs.fstatSync(fd);
        if (!tmpStat.isFile() || !isOwnedByCurrentUser(tmpStat)) {
          throw new Error('Unexpected cache temp file state');
        }
        tmpIdentity = { dev: tmpStat.dev, ino: tmpStat.ino };
        if (process.platform !== 'win32') {
          try {
            fs.fchmodSync(fd, 0o600);
          } catch {
            // ignore on filesystems without POSIX modes
          }
        }
        fs.writeFileSync(fd, data);
        fs.closeSync(fd);
        fd = null;

        // Re-validate cache directory chain & target immediately before rename
        const vRename = verifyCacheDir(rootDir, parent, dir, name);
        if (!sameVerifiedDir(vWrite, vRename)) {
          throw new Error('Cache directory changed before rename');
        }
        if (fs.realpathSync(path.dirname(targetFull)) !== vRename.realDir) {
          throw new Error('Cache parent realpath changed before rename');
        }
        try {
          const existing = fs.lstatSync(targetFull);
          if (existing.isSymbolicLink() || !existing.isFile() || !isOwnedByCurrentUser(existing)) {
            throw new Error('Refusing to overwrite symlink or non-regular cache entry');
          }
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        }
        fs.renameSync(tmpFull, targetFull);
      } catch {
        if (fd !== null) {
          try {
            fs.closeSync(fd);
          } catch {
            // ignore
          }
        }
        safeUnlinkEntry(vWrite, tmpName, tmpIdentity, (n) => n === tmpName);
      }
    },
  };
}
