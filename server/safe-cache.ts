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

function isRealDirectory(p: string): boolean {
  try {
    return fs.lstatSync(p).isDirectory();
  } catch {
    return false;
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
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    return null;
  }
  if (!isRealDirectory(parent) || !isRealDirectory(dir)) return null;

  const resolveEntry = (fileName: string): string | null => {
    if (!options.entryPattern.test(fileName)) return null;
    const full = path.resolve(dir, fileName);
    return path.dirname(full) === dir ? full : null;
  };

  const prune = (): void => {
    try {
      const entries = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isFile() && options.entryPattern.test(d.name))
        .map((d) => {
          const full = path.resolve(dir, d.name);
          return { full, mtimeMs: fs.lstatSync(full).mtimeMs };
        })
        .sort((a, b) => a.mtimeMs - b.mtimeMs);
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
      try {
        if (!fs.lstatSync(full).isFile()) return null;
        return fs.readFileSync(full);
      } catch {
        return null;
      }
    },
    write(fileName, data) {
      const full = resolveEntry(fileName);
      if (!full) return;
      const tmp = path.resolve(dir, `.tmp-${process.pid}-${Date.now()}-${fileName}`);
      try {
        prune();
        fs.writeFileSync(tmp, data, { flag: 'wx', mode: 0o600 });
        fs.renameSync(tmp, full);
      } catch {
        try {
          fs.unlinkSync(tmp);
        } catch {
          // temp file never created
        }
      }
    },
  };
}
