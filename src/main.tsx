import type { State } from './types.ts'
import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/onest'
import { Art, api } from './shared.tsx'
import './app.css'

const Dashboard = React.lazy(() => import('./Dashboard.tsx'))

const telegram = document.documentElement.hasAttribute('data-telegram')
  ? new URLSearchParams(location.hash.slice(1)).get('tgWebAppData')
  : null
if (telegram) {
  const script = document.createElement('script')
  script.src = 'https://telegram.org/js/telegram-web-app.js?65'
  script.onload = () => {
    const tg = window.Telegram!.WebApp
    tg.ready()
    tg.expand()
    if (tg.isVersionAtLeast('7.7')) tg.disableVerticalSwipes()
    if (tg.isVersionAtLeast('6.9')) tg.setHeaderColor('#17152b')
    window.dispatchEvent(new Event('telegram-ready'))
  }
  document.head.append(script)
}

function Login({
  login,
  error,
  busy,
  launch,
}: {
  login: (body: object) => void
  busy: boolean
  error: string
  launch: string | null
}) {
  // Display the intended binding only. The server verifies the signed launch before linking.
  let identity
  if (launch) {
    try {
      const account = JSON.parse(new URLSearchParams(launch).get('user')!)
      identity = account.username ? '@' + account.username : 'ID ' + account.id
    } catch {
      // Invalid launches cannot be used for binding.
    }
  }
  return (
    <main className="login">
      <form
        className="auth"
        onSubmit={(e) => {
          e.preventDefault()
          login(Object.fromEntries(new FormData(e.currentTarget)))
        }}
      >
        <Art />
        <section>
          <h1>Вход в команду</h1>
          {identity && (
            <small>
              Вход привяжет аккаунт к Telegram <b>{identity}</b>. Войдите, только если это ваш Telegram. На
              других устройствах в Telegram пароль больше не понадобится.
            </small>
          )}
          {telegram && !launch && (
            <small>
              Вход только по паролю. Для автовхода закройте приложение и откройте его заново из бота.
            </small>
          )}
          <label>
            Логин
            <input required name="login" autoCapitalize="none" autoComplete="username" maxLength={32} />
          </label>
          <label>
            Пароль
            <input required name="password" type="password" autoComplete="current-password" maxLength={256} />
          </label>
          {error && <p role="alert">{error}</p>}
          <button className="primary" disabled={busy}>
            Войти
          </button>
        </section>
      </form>
    </main>
  )
}

function App() {
  const [data, setData] = useState<State | null>()
  const [launch, setLaunch] = useState(telegram)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const serial = useRef(0)
  const hide = useRef<number>(undefined)
  function report(msg: string) {
    setMessage(msg)
    clearTimeout(hide.current)
    hide.current = window.setTimeout(() => setMessage(''), 4200)
  }
  async function refresh() {
    const id = ++serial.current
    try {
      const result = await api<State | null>('state')
      if (id === serial.current) setData(result)
    } catch (error) {
      const e = error as Error & { status?: number }
      if (id === serial.current) report(e.message)
    }
  }
  useEffect(() => {
    if (busy || data === null) return
    const reload = () => {
      if (!document.hidden) refresh()
    }
    const timer = setInterval(reload, 10000)
    document.addEventListener('visibilitychange', reload)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', reload)
    }
  }, [busy, data === null])
  useEffect(() => {
    if (telegram) run('login', { telegram })
    else refresh()
  }, [])
  async function run(path: string, body: object, after?: (data: State) => void) {
    if (busy) return
    ++serial.current
    setBusy(true)
    setMessage('')
    try {
      const value = await api<State | null>(path, body)
      ++serial.current
      setData(value)
      if (value) after?.(value)
    } catch (error) {
      const e = error as Error & { status?: number }
      if (e.status === 401 || path === 'login') setData(null)
      if (path === 'login' && e.status === 403) setLaunch(null)
      report(e.message)
      if (e.status === 409 && path !== 'login') refresh()
    } finally {
      setBusy(false)
    }
  }
  if (data === undefined) return <div className="loading">{message || 'Загрузка…'}</div>
  function login(body: object) {
    if (!launch) return run('login', body)
    run('login', { ...body, telegram: launch }, () => {
      const tg = window.Telegram?.WebApp
      if (
        tg?.requestWriteAccess &&
        tg.isVersionAtLeast('6.9') &&
        !tg.initDataUnsafe?.user?.allows_write_to_pm
      )
        tg.requestWriteAccess((ok) => {
          if (!ok) report('Чтобы получать сообщения, нажмите «Старт» в чате с ботом.')
        })
    })
  }
  if (!data) return <Login launch={launch} busy={busy} error={message} login={login} />
  return (
    <>
      <React.Suspense fallback={<div className="loading">Загружаем карту…</div>}>
        <Dashboard key={data.user} {...{ data, busy, run, report }} />
      </React.Suspense>
      {message && (
        <button
          role="status"
          className={message === 'Миссия выполнена!' ? 'toast won' : 'toast'}
          onClick={() => setMessage('')}
        >
          {message}
        </button>
      )}
    </>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
