import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { layout, saveLayout } from './settings.js'
import { check } from '../../server/validation.ts'

function read(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    return null
  }
}

function replace(file, text) {
  if (text === null) return rmSync(file, { force: true })
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temp, text, { mode: 0o600, flag: 'wx' })
    renameSync(temp, file)
  } finally {
    rmSync(temp, { force: true })
  }
}

// The demo re-seeds its example missions on each start. Restore only the
// imported home, keeping the example revision for those missions.
export function restoreGeometry(db, file) {
  const contents = read(file)
  if (contents === null) return
  const plan = JSON.parse(contents)
  check(plan?.home, 'В файле дома нет координат.')
  saveLayout(db, { version: layout(db).version, plan })
}

// Publish one complete JSON file under a fixed name outside the web root.
// The same transaction handles moving/removing a previously exported pin.
export function updateGeometry(db, file, change) {
  db.exec('BEGIN IMMEDIATE')
  let previous,
    written = false
  try {
    change()
    if (file) {
      previous = read(file)
      const home = db.prepare("SELECT place FROM places WHERE slot='home'").get()
      const { plan } = layout(db)
      const text =
        home && plan ? JSON.stringify({ ...plan, home: JSON.parse(home.place) }, null, 2) + '\n' : null
      if (text !== previous) {
        replace(file, text)
        written = true
      }
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    if (written) replace(file, previous)
    if (!e.status && e.syscall)
      check(false, 'Не удалось сохранить файл дома. Проверьте каталог геометрии.', 500)
    throw e
  }
}
