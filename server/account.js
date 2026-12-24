import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { openDB, account } from './db.js'

const [command, login, name] = process.argv.slice(2)
if (!['add', 'reset'].includes(command) || !login) {
  console.error('npm run account -- add ЛОГИН "Имя"  или  npm run account -- reset ЛОГИН')
  process.exit(1)
}
const db = openDB()
const prompt = createInterface({
  input: process.stdin,
  terminal: Boolean(process.stdin.isTTY),
  output: new Writable({
    write(chunk, encoding, done) {
      done()
    },
  }),
})
try {
  process.stderr.write('Пароль (от 8 символов): ')
  const password = await prompt.question('')
  if (process.stdin.isTTY) {
    process.stderr.write('\nПовторите пароль: ')
    if ((await prompt.question('')) !== password) throw Error('Пароли различаются.')
  }
  await account(db, login, name || login, password, command === 'reset')
  console.log(
    command === 'add' ? '\nАккаунт создан.' : '\nПароль обновлён. Сессии и привязка Telegram сброшены.',
  )
} catch (e) {
  console.error('\n' + e.message)
  process.exitCode = 1
} finally {
  prompt.close()
  db.close()
}
