import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export interface AtomicWriteOptions {
  mode?: number;
  dirMode?: number;
}

/** Write atomically (tmp file + rename). Files default to 0o600 and new directories to 0o700. */
export function writeFileAtomic(path: string, data: string, opts?: AtomicWriteOptions): void {
  const mode = opts?.mode ?? 0o600;
  mkdirSync(dirname(path), { recursive: true, mode: opts?.dirMode ?? 0o700 });
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, data, { mode, flag: 'wx' });
    chmodSync(tmp, mode);
    renameSync(tmp, path);
  } catch (e) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* ignore cleanup failure */
    }
    throw e;
  }
}

export function writeJsonAtomic(path: string, value: unknown, pretty = true, opts?: AtomicWriteOptions): void {
  writeFileAtomic(path, JSON.stringify(value, null, pretty ? 2 : undefined) + '\n', opts);
}

export function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

export { existsSync };

/** Recursively list files under `dir` whose basename passes `match`. Missing dirs yield []. Symlinked dirs are not followed. */
export async function walkFiles(dir: string, match: (name: string, fullPath: string) => boolean, strict = false): Promise<string[]> {
  const out: string[] = [];
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop()!;
    let entries;
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch (e) {
      if (strict) throw e;
      continue;
    }
    for (const e of entries) {
      const full = join(d, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile() && match(e.name, full)) out.push(full);
    }
  }
  return out.sort();
}
