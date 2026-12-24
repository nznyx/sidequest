import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/onest'
import { Art, api } from './shared.jsx'
import './app.css'

const Dashboard = React.lazy(() => import('./Dashboard.jsx'))

const telegram = document.documentElement.hasAttribute('data-telegram')
  ? new URLSearchParams(location.hash.slice(1)).get('tgWebAppData')
  : null
if (telegram) {
  const script = document.createElement('script')
  script.src = 'https://telegram.org/js/telegram-web-app.js?65'
  script.onload = () => {
    const tg = window.Telegram.WebApp
    tg.ready()
    tg.expand()
    if (tg.isVersionAtLeast('7.7')) tg.disableVerticalSwipes()
    if (tg.isVersionAtLeast('6.9')) tg.setHeaderColor('#17152b')
    window.dispatchEvent(new Event('telegram-ready'))
  }
  document.head.append(script)
}

function Login({ login, error, busy, launch }) {
  // Display the intended binding only. The server verifies the signed launch before linking.
  let identity
  if (launch) {
    try {
      const account = JSON.parse(new URLSearchParams(launch).get('user'))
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
          login(Object.fromEntries(new FormData(e.target)))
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
  const [data, setData] = useState()
  const [launch, setLaunch] = useState(telegram)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const serial = useRef(0)
  const hide = useRef()
  function report(msg) {
    setMessage(msg)
    clearTimeout(hide.current)
    hide.current = setTimeout(() => setMessage(''), 4200)
  }
  async function refresh() {
    const id = ++serial.current
    try {
      const result = await api('state')
      if (id === serial.current) setData(result)
    } catch (e) {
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
  async function run(path, body, after) {
    if (busy) return
    ++serial.current
    setBusy(true)
    setMessage('')
    try {
      const value = await api(path, body)
      ++serial.current
      setData(value)
      after?.(value)
    } catch (e) {
      if (e.status === 401 || path === 'login') setData(null)
      if (path === 'login' && e.status === 403) setLaunch(null)
      report(e.message)
      if (e.status === 409 && path !== 'login') refresh()
    } finally {
      setBusy(false)
    }
  }
  if (data === undefined) return <div className="loading">{message || 'Загрузка…'}</div>
  function login(body) {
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

createRoot(document.getElementById('root')).render(<App />)
