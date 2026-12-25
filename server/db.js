import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

export function openDB(file = process.env.DB_FILE || 'data/sidequest.sqlite') {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY CHECK(id BETWEEN 1 AND 2),
      login TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      password TEXT NOT NULL, telegram INTEGER UNIQUE
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, user INTEGER REFERENCES users, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS telegram_updates (
      id INTEGER PRIMARY KEY, received INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS telegram_dialogs (
      user INTEGER PRIMARY KEY REFERENCES users, turns TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS telegram_replies (
      id INTEGER PRIMARY KEY REFERENCES telegram_updates ON DELETE CASCADE,
      user INTEGER NOT NULL REFERENCES users, text TEXT NOT NULL, mission INTEGER REFERENCES missions
    );
    CREATE TRIGGER IF NOT EXISTS clear_dialog AFTER UPDATE OF telegram ON users
      WHEN OLD.telegram IS NOT NEW.telegram BEGIN
        DELETE FROM telegram_dialogs WHERE user=OLD.id;
        DELETE FROM telegram_replies WHERE user=OLD.id;
      END;
    CREATE TABLE IF NOT EXISTS notification_settings (
      user INTEGER PRIMARY KEY REFERENCES users, missions INTEGER NOT NULL, reminders INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS telegram_logins (
      signature TEXT PRIMARY KEY, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS places (slot TEXT PRIMARY KEY, place TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS favorites (
      owner INTEGER PRIMARY KEY, version INTEGER NOT NULL, favorites TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS layouts (version INTEGER PRIMARY KEY, plan TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS missions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, author INTEGER REFERENCES users,
      assignee INTEGER REFERENCES users, created INTEGER NOT NULL, finished INTEGER,
      status TEXT NOT NULL DEFAULT 'new', details TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1, announced INTEGER, reminder INTEGER
    );
    CREATE TABLE IF NOT EXISTS telegram_messages (
      mission INTEGER PRIMARY KEY REFERENCES missions ON DELETE CASCADE,
      chat INTEGER NOT NULL, message_id INTEGER NOT NULL, photo INTEGER NOT NULL, pending INTEGER NOT NULL
    );
    -- Receipts and reminders have their own keyboards, separate from the announcement.
    CREATE TABLE IF NOT EXISTS telegram_actions (
      chat INTEGER NOT NULL, message_id INTEGER NOT NULL, mission INTEGER NOT NULL REFERENCES missions ON DELETE CASCADE,
      PRIMARY KEY(chat, message_id)
    );
    CREATE TRIGGER IF NOT EXISTS forget_actions AFTER UPDATE OF telegram ON users
      WHEN OLD.telegram IS NOT NEW.telegram BEGIN
        DELETE FROM telegram_actions WHERE chat=OLD.telegram;
      END;
    -- Keep the message ID until the bot has marked the announcement complete.
    CREATE TRIGGER IF NOT EXISTS forget_cancelled_or_reassigned AFTER UPDATE OF finished,assignee ON missions
      WHEN NEW.status='cancelled' OR OLD.assignee<>NEW.assignee BEGIN
        DELETE FROM telegram_messages WHERE mission=NEW.id;
      END;
    DROP TRIGGER IF EXISTS forget_announcement;
    CREATE TRIGGER IF NOT EXISTS forget_chat AFTER UPDATE OF telegram ON users
      WHEN OLD.telegram IS NOT NEW.telegram BEGIN
        DELETE FROM telegram_messages WHERE chat=OLD.telegram;
      END;
    CREATE TABLE IF NOT EXISTS photos (
      mission INTEGER PRIMARY KEY REFERENCES missions ON DELETE CASCADE,
      png BLOB NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS clear_photo AFTER UPDATE OF finished ON missions
      WHEN NEW.finished IS NOT NULL BEGIN DELETE FROM photos WHERE mission=NEW.id; END;
    CREATE TABLE IF NOT EXISTS documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT, mission INTEGER NOT NULL REFERENCES missions ON DELETE CASCADE,
      name TEXT NOT NULL, content BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS attachments ON documents(mission);
    CREATE TABLE IF NOT EXISTS previews (
      mission INTEGER PRIMARY KEY REFERENCES missions ON DELETE CASCADE, jpeg BLOB NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS clear_files AFTER UPDATE OF finished ON missions
      WHEN NEW.finished IS NOT NULL BEGIN
        DELETE FROM documents WHERE mission=NEW.id;
        DELETE FROM previews WHERE mission=NEW.id;
      END;
  `)
  return db
}

async function derive(password, salt) {
  return promisify(scrypt)(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 })
}

export async function verify(password, encoded) {
  const [salt, hash] = encoded?.split(':') || ['missing', '00'.repeat(64)]
  const key = await derive(password, salt)
  return timingSafeEqual(key, Buffer.from(hash, 'hex'))
}

export async function account(db, login, name, password, reset = false) {
  if (!/^[\p{L}\d_.-]{1,32}$/u.test(login) || !name.trim() || name.length > 32)
    throw Error('Проверьте логин и имя (до 32 символов).')
  if (password.length < 8 || password.length > 256)
    throw Error('Пароль должен содержать от 8 до 256 символов.')
  const salt = randomBytes(16).toString('hex')
  const encoded = salt + ':' + (await derive(password, salt)).toString('hex')
  db.exec('BEGIN IMMEDIATE')
  try {
    const user = db.prepare('SELECT id FROM users WHERE login=?').get(login)
    if (reset) {
      if (!user) throw Error('Логин не найден.')
      db.prepare('UPDATE users SET password=?, telegram=NULL WHERE id=?').run(encoded, user.id)
      db.prepare('DELETE FROM sessions WHERE user=?').run(user.id)
    } else {
      if (user) throw Error('Этот логин уже есть.')
      if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n >= 2) throw Error('Уже есть два аккаунта.')
      db.prepare('INSERT INTO users(login,name,password) VALUES (?,?,?)').run(login, name.trim(), encoded)
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}
