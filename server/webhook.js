import { botToken, webhookPath, webhookSecret } from './telegram.js'

export async function configureWebhook(command, token, publicUrl) {
  if (!['set', 'status', 'delete'].includes(command)) throw Error('npm run webhook -- set | status | delete')
  if (!token || !publicUrl) throw Error('Задайте BOT_TOKEN и PUBLIC_URL.')
  const base = URL.parse(publicUrl)
  if (
    base?.protocol !== 'https:' ||
    base.pathname !== '/' ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !['', '80', '88', '8443'].includes(base.port)
  )
    throw Error('Для вебхука нужен HTTPS-адрес без пути на порте 443, 80, 88 или 8443.')
  const url = new URL(webhookPath, base).href
  async function call(method, body = {}) {
    const response = await fetch('https://api.telegram.org/bot' + token + '/' + method, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    }).catch(() => {
      throw Error('Не удалось подключиться к Telegram.')
    })
    const data = await response.json().catch(() => null)
    if (!response.ok || !data?.ok)
      throw Error('Telegram отклонил ' + method + ' (HTTP ' + response.status + ').')
    return data.result
  }

  const info = await call('getWebhookInfo')
  if (info.url && info.url !== url)
    throw Error('У бота уже настроен другой адрес. Проверьте PUBLIC_URL и настройки бота.')
  if (command === 'status') {
    if (!info.url) return 'Вебхук не установлен.'
    const last = info.last_error_date
      ? ' Последняя ошибка доставки ' + new Date(info.last_error_date * 1000).toISOString()
      : ''
    return 'Вебхук установлен на ' + url + '. В очереди ' + info.pending_update_count + '.' + last
  }
  if (command === 'delete') {
    if (info.url) await call('deleteWebhook')
    return 'Вебхук отключён.'
  }
  await call('setWebhook', {
    url,
    secret_token: webhookSecret(token, publicUrl),
    allowed_updates: ['message', 'callback_query'],
  })
  return 'Вебхук установлен на ' + url + '. Отправьте боту /start.'
}

if (import.meta.main) {
  try {
    if (process.env.TELEGRAM_ENABLED === 'false') throw Error('Telegram отключён в настройках.')
    console.log(await configureWebhook(process.argv[2], botToken(process.env), process.env.PUBLIC_URL))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
