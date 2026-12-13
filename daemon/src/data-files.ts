// Read-only, token-authenticated view of three files in $REFLEX_DATA
// (GET /api/data/<name>): the helpers that write them keep them out of web/,
// which reflexd serves without a token. Only the names below, only straight
// from the data folder, only regular files. O_NONBLOCK keeps a file swapped
// for a FIFO after the lstat from blocking the event loop in open().

import {closeSync, constants, fstatSync, lstatSync, openSync, readFileSync} from 'node:fs'
import {join} from 'node:path'

export const DATA_FILES: ReadonlySet<string> = new Set(['machines.json', 'setup.json', 'profile-usage.json'])
export const MAX_DATA_BYTES = 1024 * 1024
export const DATA_PREFIX = '/api/data/'

export type DataFileResult = {ok: true; body: string} | {ok: false; status: 404 | 413; error: string}

const NOT_FOUND: DataFileResult = {ok: false, status: 404, error: 'not found'}

export function readDataFile(dataDir: string, name: string): DataFileResult {
  if (!dataDir || !DATA_FILES.has(name)) return NOT_FOUND
  const path = join(dataDir, name)
  try {
    if (!lstatSync(path).isFile()) return NOT_FOUND
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const st = fstatSync(fd)
      if (!st.isFile()) return NOT_FOUND
      if (st.size > MAX_DATA_BYTES) return {ok: false, status: 413, error: 'file too large'}
      return {ok: true, body: readFileSync(fd, 'utf8')}
    } finally {
      closeSync(fd)
    }
  } catch {
    return NOT_FOUND
  }
}
