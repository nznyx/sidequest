import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openDB } from './legacy/db.js'

// Seed a legacy database to exercise upgrades, including old scrypt hashes.
export function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'sidequest-test-'))
  const file = join(dir, 'fixture.sqlite')
  symlinkSync(resolve('dist'), join(dir, 'dist'))
  const db = openDB(file)
  const close = db.close.bind(db)
  db.close = () => {
    close()
    rmSync(dir, { recursive: true, force: true })
  }
  db.dir = dir
  db.file = file
  return db
}

export async function server(db, { publicUrl = '', token = '' } = {}) {
  const child = spawn(resolve('backend/target/debug/sidequest'), [], {
    cwd: db.dir,
    env: {
      PUBLIC_URL: publicUrl,
      BOT_TOKEN: token,
      PORT: '0',
      DB_FILE: db.file,
      HTTPS_PROXY: 'http://127.0.0.1:1',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const stop = () => child.kill()
  process.once('exit', stop)
  child.once('exit', () => process.off('exit', stop))
  const url = await new Promise((ok, fail) => {
    child.once('error', fail)
    child.once('exit', () => fail(Error('Rust server exited')))
    child.stdout.once('data', (data) => ok(String(data).trim().split(' ').at(-1)))
  })
  return { url, close: stop }
}
