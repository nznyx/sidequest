import type {
  Action,
  Report,
  Context,
  Place,
  State,
  Selection,
  Inside,
  Mission,
  HomeMission,
  Draft,
  Pin,
  Plan,
  MapControls,
  TelegramApp,
  CityMap,
} from './types.ts'
import { useEffect, useRef, useState, useMemo } from 'react'
import {
  ArrowLeft,
  Bell,
  ChevronDown,
  LogOut,
  Maximize,
  Minimize,
  Pencil,
  Send,
  Star,
  PanelsTopLeft,
  LocateFixed,
} from 'lucide-react'
import { missionIcon, slots, Close, api } from './shared.tsx'
import { normalizePlan, roomTarget } from '../server/plan.ts'
import { Board, Editor, Details, Header, newDraft, editDraft } from './Missions.tsx'
import { useWeather, Weather } from './Weather.tsx'
import { City, SearchBox } from './City.tsx'

import { Home, PlanUpload, blankPlan } from './Home.tsx'
import { indoorPoint } from './MapHome.tsx'
import { MapCard } from './MissionCard.tsx'
import { Favorites, PlaceMenu, favoritePoint } from './Favorites.tsx'
import { brand, coordinates, samePlace, glyph, mergeFavorites } from './places.ts'
import { makeSnapshot } from './Snapshot.tsx'
import '@fontsource/oswald/cyrillic-600.css'
import '@fontsource/oswald/latin-600.css'
import './adventure.css'

function DesktopSize({ report }: { report: Report }) {
  const [, redraw] = useState(0)
  useEffect(() => {
    const update = () => redraw((n) => n + 1)
    const failed = () => report('Этот клиент Telegram не поддерживает полный экран.')
    let app: TelegramApp | undefined
    function setup() {
      app = window.Telegram?.WebApp
      app?.onEvent?.('fullscreenChanged', update)
      app?.onEvent?.('fullscreenFailed', failed)
      update()
    }
    setup()
    window.addEventListener('telegram-ready', setup)
    return () => {
      window.removeEventListener('telegram-ready', setup)
      app?.offEvent?.('fullscreenChanged', update)
      app?.offEvent?.('fullscreenFailed', failed)
    }
  }, [])
  const tg = window.Telegram?.WebApp
  if (
    !tg ||
    !['tdesktop', 'macos', 'weba', 'webk', 'web', 'unigram'].includes(tg?.platform) ||
    !tg.isVersionAtLeast('8.0') ||
    !tg.requestFullscreen
  )
    return null
  const label = tg.isFullscreen ? 'Выйти из полноэкранного режима' : 'На весь экран'
  return (
    <button
      className="square"
      title={label}
      aria-label={label}
      onClick={() => (tg.isFullscreen ? tg.exitFullscreen() : tg.requestFullscreen())}
    >
      {tg.isFullscreen ? <Minimize size={20} /> : <Maximize size={20} />}
    </button>
  )
}

function Profile({
  data,
  back,
  save,
  pick,
  run,
  busy,
  report,
  favorites,
  home,
}: Context & {
  back: Action
  save: (slot: string, place?: Place | null) => void
  pick: (slot: string) => void
  favorites: Action
  home: (file?: Plan) => void
}) {
  const me = data.users.find((u) => u.id === data.user)!
  const [unlink, setUnlink] = useState(false)
  const partner = data.users.find((u) => u !== me)
  function link() {
    const tg = window.Telegram?.WebApp
    if (!tg?.initData) return report('Для подключения откройте Sidequest из меню бота в Telegram.')
    const connect = () => run('telegram', { data: tg.initData }, () => report('Telegram привязан'))
    if (tg.isVersionAtLeast('6.9'))
      tg.requestWriteAccess((ok) => (ok ? connect() : report('Для уведомлений разрешите боту писать вам.')))
    else connect()
  }
  return (
    <>
      <Header title={me.name} back={back} />
      <div className="scroll profile">
        {data.demo && partner && (
          <div className="note">
            Локальное демо. Дом и план сохраняются на диске. Остальные изменения сбросятся при перезапуске.
            <button className="secondary" onClick={() => run('login', { user: partner.id }, back)}>
              Войти как {partner.name}
            </button>
          </div>
        )}
        {!partner && <p>Пока вы в команде одни. Создайте второй аккаунт на сервере.</p>}
        <h3>Наши места</h3>
        {slots(data)
          .filter((s) => s.id === 'home' || s.id.endsWith(String(data.user)))
          .map((s) => (
            <div className="placeRow" key={s.id}>
              <button onClick={() => pick(s.id)}>
                <s.icon />
                <span>
                  {s.label}
                  <small>{data.places[s.id]?.name || 'Указать на карте'}</small>
                </span>
                <Pencil size={17} />
              </button>
              {data.places[s.id] && <Close label={'Убрать ' + s.label} onClick={() => save(s.id, null)} />}
            </div>
          ))}
        <p>Дом общий, место работы у каждого своё. Обе точки видны вашей команде.</p>
        {data.places.home && (
          <button className="secondary" onClick={() => home()}>
            <PanelsTopLeft size={18} />
            {data.layout.plan ? 'План дома' : 'Добавить план дома'}
          </button>
        )}
        <PlanUpload
          profile
          error={report}
          load={(plan) => {
            if (!plan.home && !data.places.home)
              return report('В файле нет координат. Сначала отметьте дом на карте.')
            home(plan)
          }}
        />
        <button className="secondary" onClick={favorites}>
          <Star size={18} />
          Важные места
        </button>
        {data.bot && (
          <>
            <h3>
              <Send size={18} />
              Telegram
            </h3>
            {data.connected ? (
              <>
                <small>Вход через Telegram подключён на всех устройствах.</small>
                {Object.entries({ missions: 'Новые миссии', reminders: 'Напоминания о сроках' }).map(
                  ([key, label]) => (
                    <button
                      className="notificationRow"
                      role="switch"
                      aria-checked={data.notifications[key as keyof State['notifications']]}
                      disabled={busy}
                      key={key}
                      onClick={() =>
                        run('notifications', {
                          ...data.notifications,
                          [key]: !data.notifications[key as keyof State['notifications']],
                        })
                      }
                    >
                      {label}
                      <span />
                    </button>
                  ),
                )}
                {unlink && (
                  <p>Автовход и сообщения отключатся. На других устройствах нужно будет войти заново.</p>
                )}
                <button
                  className="secondary unlink"
                  disabled={busy}
                  onClick={() =>
                    unlink ? run('telegram', { unlink: true }, () => setUnlink(false)) : setUnlink(true)
                  }
                >
                  {unlink ? 'Да, отвязать' : 'Отвязать Telegram'}
                </button>
                {unlink && (
                  <button className="secondary" onClick={() => setUnlink(false)}>
                    Оставить привязку
                  </button>
                )}
              </>
            ) : (
              <>
                <p>Войдите из чата с ботом, чтобы подключить автовход и сообщения.</p>
                {window.Telegram?.WebApp?.initData && (
                  <button className="secondary" disabled={busy} onClick={link}>
                    <Bell size={18} />
                    Привязать Telegram
                  </button>
                )}
              </>
            )}
          </>
        )}
        {!data.demo && (
          <button className="danger" disabled={busy} onClick={() => run('logout', {})}>
            <LogOut size={18} />
            Выйти
          </button>
        )}
      </div>
    </>
  )
}

function groupedPoints(data: State, target: string | null, homeTasks: HomeMission[]) {
  const groups = new Map<string, Pin>()
  for (const m of data.missions) {
    if (m.finished || !m.place) continue
    const key = coordinates(m.place)
    if (!groups.has(key)) groups.set(key, { place: m.place, type: m.type, label: m.title, key, tasks: [] })
    groups.get(key)!.tasks!.push(m)
  }
  for (const slot of slots(data)) {
    const place = data.places[slot.id]
    if (!place || target === slot.id) continue
    const key = coordinates(place)
    const street = groups.get(key)
    const pin = { place, key, label: slot.label, slot: slot.id }
    if (slot.id === 'home') {
      // Outside, the house represents the address and all floors. Keep the
      // address pin for the cutaway, where indoor missions have their own pins.
      groups.set(key, { ...pin, type: 'home', street, tasks: [...(street?.tasks || []), ...homeTasks] })
    } else if (!street) groups.set(key, { ...pin, type: 'work' })
  }
  return [...groups.values()]
}
export default function Dashboard({ data, run, busy, report }: Context) {
  const requested = Number(new URLSearchParams(location.search).get('mission'))
  const [selected, setSelected] = useState<number | null>(requested)
  const [screen, setScreen] = useState(requested ? 'detail' : 'list')
  const [history, setHistory] = useState(false)
  const [peek, setPeek] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [target, setTarget] = useState<string | null>(null)
  const [point, setPoint] = useState<Place | null>(null)
  const [docked, setDocked] = useState(false)
  const [scope, setScope] = useState('family')
  const [editPoint, setEditPoint] = useState<ReturnType<typeof favoritePoint> | null>(null)
  const [room, setRoom] = useState<Selection | null>(null)
  const [editPlan, setEditPlan] = useState<Plan | null>(null)
  const [imported, setImported] = useState<Plan | null>(null)
  const [level, setLevel] = useState(data.layout.plan?.floors[0]?.level)
  const [archived, setArchived] = useState<Record<number, Plan>>({})
  const [capturing, setCapturing] = useState(false)
  const [mapInstance, setMapInstance] = useState<CityMap | null>(null)
  const map = useRef<MapControls>({})
  const oldCamera = useRef<import('maplibre-gl').EaseToOptions | null>(null)
  const [area, setArea] = useState<string | null>(null)
  const sky = useWeather(area)
  const favorites = useMemo(
    () => mergeFavorites(data.favorites),
    [data.favorites.family.version, data.favorites.personal.version],
  )
  // Apply the same opening format to saved and archived plans, including older doors.
  const plan = useMemo(() => data.layout.plan && normalizePlan(data.layout.plan), [data.layout.version])
  const home = data.places.home
  // Moving or turning a plan creates a revision too. Keep its tasks on the same
  // objects only if the entire normalized layout still matches.
  const sameLayout = useMemo(() => {
    const versions = new Set([data.layout.version])
    if (!plan) return versions
    const floors = JSON.stringify(plan.floors)
    for (const [version, old] of Object.entries(archived))
      if (plan.floorHeight === old.floorHeight && JSON.stringify(old.floors) === floors)
        versions.add(Number(version))
    return versions
  }, [plan, archived, data.layout.version])
  const homeTasks = data.missions.filter(
    (m): m is HomeMission => !m.finished && !!m.inside && sameLayout.has(m.inside.version),
  )
  const floorLevel = plan?.floors.find((f) => f.level === level)?.level ?? plan?.floors[0]?.level
  const me = data.users.find((u) => u.id === data.user)!
  const current = data.missions.find((m) => m.id === selected)
  const picking = screen === 'pick'
  const canPickIndoor = picking && target === 'mission' && !!home && !!plan
  const detail = screen === 'detail' ? current : undefined
  const creating = screen === 'create' && !!draft
  const inside = detail?.inside || (creating ? draft.inside : null)
  const currentPlan = !inside || sameLayout.has(inside.version) ? plan : archived[inside.version]
  const atHome = screen === 'home'
  const activePlan = (atHome && editPlan) || currentPlan || plan
  const activeLevel = inside?.level || (atHome && room?.level) || floorLevel
  const anchor = indoorPoint(home, currentPlan, inside)
  const browsing = picking || screen === 'place'
  const locationPoint = browsing ? point : creating ? draft?.place : null
  const group = groupedPoints(data, target, homeTasks)
  const match = group.find((p) => samePlace(p.place, locationPoint))
  const points: Pin[] = group
    .filter((p) => (!detail || !samePlace(detail.place, p.place)) && !(p === match && locationPoint?.icon))
    .map((p) => ({ ...p, highlight: p === match }))
  if (locationPoint && !match && !locationPoint.icon)
    points.push({ place: locationPoint, label: locationPoint.name, key: 'cursor', type: 'cursor' })
  function missionPlace(place: Place, preset: string) {
    const saved = favorites.points.find((p) => samePlace(p, place) && brand(p.name) === brand(place.name))
    return (
      saved || {
        ...place,
        preset,
        icon: place.name === 'Точка на карте' ? null : glyph({ ...place, preset }),
      }
    )
  }
  function go(p: Place, zoom?: number) {
    requestAnimationFrame(() => map.current.go?.(p, zoom))
  }
  function remember() {
    if (!mapInstance || oldCamera.current) return
    oldCamera.current = {
      center: mapInstance.getCenter(),
      zoom: mapInstance.getZoom(),
      pitch: mapInstance.getPitch(),
      bearing: mapInstance.getBearing(),
      padding: mapInstance.getPadding(),
    }
  }
  function board(restore = true) {
    setTarget(null)
    setPoint(null)
    setScreen('list')
    setSelected(null)
    setDraft(null)
    setDocked(false)
    setEditPoint(null)
    setEditPlan(null)
    setImported(null)
    setRoom(null)
    const previous = oldCamera.current
    oldCamera.current = null
    if (restore && previous && mapInstance)
      requestAnimationFrame(() => {
        mapInstance.resize()
        mapInstance.easeTo({ ...previous, duration: 350 })
      })
  }
  function back() {
    if (capturing) return
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')
    if (dialog) return dialog.close()
    if (picking) {
      setTarget(null)
      setPoint(null)
      setScreen(target === 'mission' ? 'create' : target === 'custom' ? 'favorites' : 'profile')
    } else if (screen === 'home') window.dispatchEvent(new Event('sidequest-home-back'))
    else if (screen === 'favorites' && editPoint) setEditPoint(null)
    else if (creating && draft?.id && current) {
      setDraft(null)
      setDocked(false)
      show(current)
    } else board()
  }
  useEffect(() => {
    if (requested) window.history.replaceState(null, '', '/' + location.hash)
  }, [])
  useEffect(() => {
    if (screen === 'detail' && !current) {
      board()
      report('Эта миссия уже недоступна.')
    }
    if (screen === 'home' && !home && !imported) board()
  }, [current, screen, home, imported])
  useEffect(() => {
    const needed = new Set<number>()
    if (inside) needed.add(inside.version)
    for (const m of data.missions)
      if (!m.finished && m.inside && roomTarget(plan, m.inside).room) needed.add(m.inside.version)
    let cancelled = false
    for (const version of needed) {
      if (version === data.layout.version || archived[version]) continue
      api<{ plan: Plan }>('layouts/' + version)
        .then((result) => {
          if (!cancelled) setArchived((prev) => ({ ...prev, [version]: normalizePlan(result.plan) }))
        })
        .catch((e) => {
          if (!cancelled && version === inside?.version) report(e.message)
        })
    }
    return () => {
      cancelled = true
    }
  }, [inside?.version, data.layout.version, data.missions])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.curtain,dialog[open]')) back()
    }
    function setup() {
      const button = window.Telegram?.WebApp?.BackButton
      if (!button) return
      if (screen === 'list') button.hide()
      else button.show()
      button.onClick(back)
    }
    setup()
    window.addEventListener('keydown', key)
    window.addEventListener('telegram-ready', setup)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('telegram-ready', setup)
      window.Telegram?.WebApp?.BackButton?.offClick(back)
    }
  })
  function show(m: Mission) {
    remember()
    setSelected(m.id)
    setScreen('detail')
    setPoint(null)
    setTarget(null)
    setEditPlan(null)
  }
  function create(previous?: Mission | null, place?: Place | null, inside?: Inside | null, title?: string) {
    remember()
    const location = inside || previous?.inside
    const next = newDraft(
      data,
      previous,
      place,
      place?.preset || (inside ? 'other' : undefined),
      location && sameLayout.has(location.version) ? { ...location, version: data.layout.version } : null,
    )
    if (inside) {
      next.place = null
      next.title = title || ''
    }
    if (previous?.inside && !next.inside) report('План изменился. Выберите комнату заново.')
    setDraft(next)
    setScreen('create')
    setSelected(null)
    setTarget(null)
    setPoint(null)
  }
  function pick(slot: string) {
    const p = slot === 'mission' ? draft?.place : slot === 'custom' ? editPoint!.point : data.places[slot]
    setPoint(null)
    setTarget(slot)
    setScreen('pick')
    if (p?.lat != null && p.lng != null) go({ ...p, lat: p.lat, lng: p.lng }, 17)
  }
  function choose(p: Place) {
    remember()
    setPoint(p.custom ? { ...p, icon: glyph(p) } : p)
    if (!picking) setScreen('place')
  }
  function save(slot: string, p?: Place | null) {
    run('places', { slot, place: p }, () => {
      setTarget(null)
      setScreen('profile')
      setPoint(null)
      report(p ? 'Место сохранено' : 'Место убрано')
    })
  }
  function usePoint() {
    if (!point) return
    if (!picking) return create(null, point)
    if (target === 'mission') {
      setDraft({ ...draft!, inside: null, place: point })
      setScreen('create')
      setTarget(null)
    } else if (target === 'custom') {
      const value = editPoint!.point
      setEditPoint({
        ...editPoint!,
        point: {
          ...value,
          lng: point.lng,
          lat: point.lat,
          name: value.name || point.name,
          address: value.address || point.address || '',
        },
      })
      setScreen('favorites')
      setTarget(null)
    } else if (target) save(target, point)
    setPoint(null)
  }
  function openFavorites(p?: Place) {
    const nextScope = p?.scope || scope
    setScope(nextScope)
    setEditPoint(p ? favoritePoint(p, nextScope, data.favorites[nextScope].version) : null)
    setScreen('favorites')
  }
  function enterHome(selection?: Selection | null, planFile: Plan | null = null) {
    if (!home && !planFile?.home) return pick('home')
    if (atHome) return setRoom(selection ?? null)
    const fromDraft = creating || canPickIndoor
    if (planFile) remember()
    const preview = planFile || (!plan ? blankPlan() : null)
    const initial = selection?.level || preview?.floors[0].level || floorLevel
    setTarget(fromDraft ? 'room' : null)
    setRoom(selection || { level: initial ?? 1 })
    setImported(planFile)
    setEditPlan(preview)
    setScreen('home')
    setPoint(null)
    if (!selection || fromDraft || preview) recenter()
  }
  function recenter() {
    requestAnimationFrame(() => map.current.home?.())
  }
  function chooseRoom(inside: Inside, title?: string) {
    if (target === 'room') {
      setDraft({ ...draft!, place: null, inside })
      setTarget(null)
      setScreen('create')
    } else create(null, null, inside, title)
  }
  function act(action: string, index?: number) {
    run('change', { id: selected, version: current!.version, action, index }, () => {
      if (action === 'finish' || action === 'cancel') {
        board()
        report(action === 'finish' ? 'Миссия выполнена!' : 'Миссия отменена')
        if (action === 'finish') window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred('success')
      }
    })
  }
  async function submit(body: Draft) {
    if (busy || capturing) return
    let preview = null
    if (data.bot) {
      setCapturing(true)
      try {
        preview = await makeSnapshot(body, sky, currentPlan || plan, data.timeZone)
      } catch {
        /* Send the notification even if the map is offline. */
      } finally {
        setCapturing(false)
      }
    }
    if (body.id)
      return run('edit', { ...body, preview }, (result) => {
        setDraft(null)
        setDocked(false)
        show(result.missions.find((m) => m.id === body.id)!)
        report('Изменения сохранены')
      })
    run('missions', { ...body, preview }, () => {
      setHistory(false)
      setPeek(false)
      board(!body.place)
      report(data.bot && !preview ? 'Миссия создана. Уведомление без снимка.' : 'Миссия создана')
      if (body.place) go(body.place, 15.8)
    })
  }
  const card = creating ? (
    <MapCard
      kind="create"
      type={missionIcon(draft)}
      map={mapInstance}
      place={anchor || draft.place}
      docked={docked && !draft.inside}
      back={back}
    >
      <Editor
        {...{ data, draft, setDraft, back, docked, submit, capturing }}
        busy={busy || capturing}
        pick={() => pick('mission')}
        chooseRoom={() => enterHome(draft.inside)}
        toggleDock={() => setDocked(!docked)}
      />
    </MapCard>
  ) : (
    detail && (
      <MapCard
        key={detail.id}
        kind="detail"
        map={mapInstance}
        place={anchor || (detail.finished ? null : detail.place)}
        type={missionIcon(detail)}
        back={() => board(false)}
      >
        <Details
          data={data}
          busy={busy}
          back={back}
          act={act}
          m={detail}
          repeat={create}
          edit={() => {
            setDraft(editDraft(data, detail))
            setScreen('create')
          }}
          sky={sky}
          plan={currentPlan}
          go={() => {
            if (detail.place) {
              board(false)
              go(detail.place, 17)
            }
          }}
          another={() => {
            if (detail.inside) {
              if (!sameLayout.has(detail.inside.version)) return enterHome()
              return create(null, null, detail.inside)
            }
            create(null, missionPlace(detail.place!, detail.type))
          }}
          changePhoto={(photo) => run('photo', { id: selected, version: detail.version, photo })}
          changeDocument={(patch) => run('document', { id: selected, version: detail.version, ...patch })}
        />
      </MapCard>
    )
  )
  return (
    <main
      className={
        'dashboard sky-' +
        sky.theme +
        ' ' +
        screen +
        (peek && (screen === 'list' || atHome) ? ' peek' : '') +
        (browsing && point ? ' chosen' : '') +
        (inside ? ' indoor' : '') +
        (atHome && editPlan ? ' editingHome' : '')
      }
    >
      <div className="mapFrame">
        <City
          control={map}
          sky={sky}
          onArea={setArea}
          points={points}
          report={report}
          picking={picking}
          pickIndoor={canPickIndoor && !point}
          mode={screen}
          onReady={setMapInstance}
          venue={locationPoint}
          favorites={favorites}
          home={activePlan?.home || home}
          plan={activePlan}
          level={activeLevel}
          homeTasks={homeTasks}
          openMission={canPickIndoor || target === 'room' ? null : show}
          setLevel={setLevel}
          enterHome={enterHome}
          editing={atHome && !!editPlan}
          selection={atHome ? room : null}
          onLeave={() => {
            if (atHome && !editPlan && target !== 'room') board(false)
          }}
          onHome={() => {
            if (canPickIndoor) return enterHome()
            if (atHome) return recenter()
            if (!home) return pick('home')
            if (!plan) return enterHome()
            setPeek(true)
            recenter()
          }}
          onPick={(p) => {
            if (['create', 'profile', 'home', 'favorites'].includes(screen)) return
            if (detail) return board()
            if (!picking && p.tasks?.length === 1) return show(p.tasks[0])
            if (p.slot) choose({ ...p.place, name: p.label, preset: 'other' })
            else if (p.tasks) choose(missionPlace(p.place, p.type))
            else choose(p.place)
          }}
        />
        {(screen === 'list' || (picking && !point)) && (
          <div className="mapTop">
            {picking && (
              <button className="square" onClick={back} aria-label="Назад">
                <ArrowLeft />
              </button>
            )}
            <SearchBox control={map} onPlace={choose} />
            {!picking && (
              <>
                <Weather {...sky} />
                {data.bot && <DesktopSize report={report} />}
                <button
                  className="square favoriteShortcut"
                  aria-label="Важные места"
                  onClick={() => openFavorites()}
                >
                  <Star size={21} />
                </button>
                <button className="account" aria-label="Профиль" onClick={() => setScreen('profile')}>
                  <span>{me.name[0].toUpperCase()}</span>
                  <strong>{me.name}</strong>
                  {data.demo && <small className="demoLabel">Демо</small>}
                  <ChevronDown size={16} />
                </button>
              </>
            )}
          </div>
        )}
        {picking && !point && (
          <div className="pickHint">
            <LocateFixed size={18} />
            Выберите место на карте или через поиск
          </div>
        )}
      </div>
      {['list', 'profile', 'favorites'].includes(screen) && (
        <aside className="panel" key={screen}>
          {screen === 'list' && (
            <Board
              profile={() => setScreen('profile')}
              {...{ data, history, setHistory, peek, setPeek, create }}
              open={show}
            />
          )}
          {screen === 'profile' && (
            <Profile
              {...{ data, back, save, pick, run, busy, report }}
              favorites={() => openFavorites()}
              home={(file) => enterHome(null, file)}
            />
          )}
          {screen === 'favorites' && (
            <Favorites
              {...{ data, run, busy, scope, setScope, pick, report }}
              back={() => board()}
              locate={setEditPoint}
              edit={editPoint}
              go={choose}
            />
          )}
        </aside>
      )}
      {browsing && point && (
        <MapCard
          kind="place"
          map={mapInstance}
          place={point}
          back={() => (picking ? setPoint(null) : board(false))}
          offset={point.icon ? 39 : 78}
        >
          <PlaceMenu
            point={point}
            update={setPoint}
            back={back}
            busy={busy}
            picking={picking}
            usePoint={usePoint}
            addPoint={() => openFavorites(point)}
            missions={match?.tasks || []}
            show={show}
            enterHome={(!picking || canPickIndoor) && samePlace(point, home) ? () => enterHome() : null}
          />
        </MapCard>
      )}
      {card}
      {atHome && activePlan && (home || imported) && (
        <Home
          {...{ data, busy, run, report, homeTasks, setLevel, recenter }}
          plan={activePlan}
          editing={!!editPlan}
          setDraft={setEditPlan}
          map={mapInstance}
          selection={room}
          setSelection={setRoom}
          choose={chooseRoom}
          open={show}
          picking={target === 'room'}
          imported={imported}
          back={() => {
            if (target === 'room') {
              setScreen('create')
              setTarget(null)
              setEditPlan(null)
            } else board(!!editPlan && !!imported)
          }}
        />
      )}
    </main>
  )
}
