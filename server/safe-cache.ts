/**
 * Symlink-safe, owner-only disk cache helpers for partner responses (`.cache/<name>/`).
 *
 * - The cache directory must be a real directory (no symlink) inside the project.
 * - Entries are read only when they are regular files (never through a symlink).
 * - Writes go to an exclusive temp file (mode 0600) and are renamed into place, so a planted
 *   symlink at the target name is replaced instead of followed.
 * - Housekeeping deletes only regular files whose names match the cache's own pattern.
 */
import fs from 'node:fs';
import path from 'node:path';

export type SafeCache = {
  dir: string;
  read(fileName: string): Buffer | null;
  write(fileName: string, data: string | Buffer): void;
};

const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;

/** True only for a regular file (not a symlink) whose real path stays inside `baseDir`. */
export function isContainedRegularFile(full: string, baseDir: string): boolean {
  try {
    if (!fs.lstatSync(full).isFile()) return false;
    const realBase = fs.realpathSync(baseDir);
    return fs.realpathSync(full).startsWith(realBase + path.sep);
  } catch {
    return false;
  }
}

/**
 * TOCTOU-safe file reader: opens the file with O_NOFOLLOW, verifies `fstatSync(fd).isFile()`,
 * optionally verifies realpath containment inside `baseDir`, and reads directly from `fd`.
 */
export function readRegularFileSafe(full: string, baseDir?: string): Buffer | null {
  let fd: number | null = null;
  try {
    if (baseDir) {
      const realBase = fs.realpathSync(baseDir);
      const realFull = fs.realpathSync(full);
      if (!realFull.startsWith(realBase + path.sep)) return null;
    }
    fd = fs.openSync(full, fs.constants.O_RDONLY | O_NOFOLLOW);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return null;
    // Double-check symlink on platforms where O_NOFOLLOW is 0 (Windows)
    if (O_NOFOLLOW === 0 && !fs.lstatSync(full).isFile()) return null;
    return fs.readFileSync(fd);
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}

function isRealDirectory(p: string): boolean {
  try {
    return fs.lstatSync(p).isDirectory();
  } catch {
    return false;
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

/**
 * Opens (and creates) `.cache/<name>` under `rootDir`. Returns null when the cache path is a
 * symlink or not a directory — callers then simply skip caching.
 */
export function openSafeCache(
  name: string,
  options: { entryPattern: RegExp; maxEntries: number; rootDir?: string },
): SafeCache | null {
  const rootDir = options.rootDir ?? process.cwd();
  const parent = path.resolve(rootDir, '.cache');
  const dir = path.resolve(parent, name);
  try {
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    return null;
  }
  if (!isRealDirectory(parent) || !isRealDirectory(dir)) return null;
  enforceOwnerOnlyDirMode(parent);
  enforceOwnerOnlyDirMode(dir);

  const resolveEntry = (fileName: string): string | null => {
    if (!options.entryPattern.test(fileName)) return null;
    const full = path.resolve(dir, fileName);
    return path.dirname(full) === dir ? full : null;
  };

  const prune = (): void => {
    try {
      const candidates = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isFile() && !d.isSymbolicLink() && options.entryPattern.test(d.name));
      const entries: { full: string; mtimeMs: number }[] = [];
      for (const d of candidates) {
        const full = path.resolve(dir, d.name);
        let fd: number | null = null;
        try {
          fd = fs.openSync(full, fs.constants.O_RDONLY | O_NOFOLLOW);
          const st = fs.fstatSync(fd);
          if (st.isFile()) {
            entries.push({ full, mtimeMs: st.mtimeMs });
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
      entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const e of entries.slice(0, Math.max(0, entries.length - options.maxEntries))) {
        fs.unlinkSync(e.full);
      }
    } catch {
      // Non-critical cache housekeeping
    }
  };

  return {
    dir,
    read(fileName) {
      const full = resolveEntry(fileName);
      if (!full) return null;
      return readRegularFileSafe(full, dir);
    },
    write(fileName, data) {
      const full = resolveEntry(fileName);
      if (!full) return;
      const tmp = path.resolve(dir, `.tmp-${process.pid}-${Date.now()}-${fileName}`);
      let fd: number | null = null;
      try {
        prune();
        fd = fs.openSync(
          tmp,
          fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NOFOLLOW,
          0o600,
        );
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
        fs.renameSync(tmp, full);
      } catch {
        if (fd !== null) {
          try {
            fs.closeSync(fd);
          } catch {
            // ignore
          }
        }
        try {
          fs.unlinkSync(tmp);
        } catch {
          // temp file never created
        }
      }
    },
  };
}
