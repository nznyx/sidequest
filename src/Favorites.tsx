import type { Action, Context, Place, FavoritesGroup, Mission } from './types.ts'
import { useState } from 'react'
import {
  Pencil,
  Plus,
  Trash2,
  Check,
  LocateFixed,
  Navigation,
  ChevronRight,
  MapPinPlus,
  House,
} from 'lucide-react'
import { types, TypeIcon, missionIcon, Close, momentText } from './shared.tsx'
import { Header } from './Missions.tsx'
import { brand, glyph, yandex } from './places.ts'
import { symbolStyle } from './poi.ts'
import { placeColors } from '../server/validation.ts'

function PlaceIcon({ point }: { point: Pick<Place, 'name' | 'preset' | 'color'> }) {
  const { path, background, stroke } = symbolStyle(glyph(point))
  return (
    <svg
      aria-hidden="true"
      width="30"
      height="30"
      viewBox="0 0 24 24"
      fill="none"
      stroke={stroke}
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="11" fill={background} strokeWidth="1.35" />
      <path d={path} />
    </svg>
  )
}

export type FavoriteEdit = ReturnType<typeof favoritePoint>
export function favoritePoint(p: Place | null, scope = 'family', version?: number) {
  const name = p?.name === 'Точка на карте' ? '' : p?.name || ''
  return {
    scope: p?.scope || scope,
    existing: !!p?.custom,
    version,
    point: {
      name,
      address: p?.address || '',
      lat: p?.lat,
      lng: p?.lng,
      preset: p?.preset || 'other',
      color: p?.color,
      id: p?.custom && p.id ? p.id : crypto.getRandomValues(new Uint32Array(2)).join('-'),
    },
  }
}
function Visibility({ scope, change }: { scope: string; change: (next: string) => void }) {
  return (
    <div className="toggle">
      {['family', 'personal'].map((id, i) => (
        <button
          key={id}
          className={id === scope ? 'selected' : ''}
          aria-pressed={id === scope}
          onClick={() => change(id)}
        >
          {i ? 'Личные' : 'Семейные'}
        </button>
      ))}
    </div>
  )
}
export function Favorites({
  data,
  run,
  busy,
  back,
  locate,
  edit,
  scope,
  setScope,
  pick,
  go,
  report,
}: Context & {
  back: Action
  locate: (point: FavoriteEdit | null) => void
  edit: FavoriteEdit | null
  scope: string
  setScope: (s: string) => void
  pick: (slot: string) => void
  go: (p: Place) => void
}) {
  const [name, setName] = useState('')
  const [renaming, setRenaming] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const group = data.favorites[scope]
  function save(changes: Partial<FavoritesGroup>, after?: Action) {
    const version = edit?.existing ? edit.version : group.version
    run('favorites', { scope, ...group, ...changes, version }, () => {
      after?.()
      report('Важные места обновлены')
    })
  }
  function changeScope(next: string) {
    setScope(next)
    setName('')
    setRenaming(null)
    setConfirm(null)
  }
  function addName() {
    const next = name.trim()
    if (!next) return
    if (renaming && !group.names.includes(renaming))
      return report('Это название уже изменили. Выберите его заново.')
    if (group.names.some((n) => n !== renaming && brand(n) === brand(next)))
      return report('Это название уже есть в списке')
    const names = !renaming ? [next, ...group.names] : group.names.map((n) => (n === renaming ? next : n))
    save({ names }, () => {
      setName('')
      setRenaming(null)
    })
  }
  const p = edit?.point
  const change = (changes: Partial<Place>) =>
    edit && locate({ ...edit, point: { ...edit.point, ...changes } })
  if (p && edit)
    return (
      <>
        <Header title={edit.existing ? 'Изменить место' : 'Своё место'} back={() => locate(null)} />
        <div className="scroll editor">
          {!edit.existing && (
            <Visibility
              scope={scope}
              change={(next) => {
                setScope(next)
                locate({ ...edit, scope: next })
              }}
            />
          )}
          <label>
            Название места
            <input
              maxLength={180}
              placeholder="Например, Ozon"
              value={p.name}
              onChange={(e) => change({ name: e.target.value })}
            />
          </label>
          <label>
            Адрес или ориентир
            <input
              maxLength={300}
              placeholder="Вход со двора"
              value={p.address}
              onChange={(e) => change({ address: e.target.value })}
            />
          </label>
          <label>
            Категория
            <select value={p.preset} onChange={(e) => change({ preset: e.target.value })}>
              {Object.entries(types).map(([id, t]) => (
                <option key={id} value={id}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          <div className="placePalette" role="group" aria-label="Цвет значка">
            <div>
              Цвет значка <span>{p.color ? placeColors[p.color][0] : 'Авто'}</span>
            </div>
            {['', ...Object.keys(placeColors)].map((id) => {
              const label = id ? placeColors[id][0] : 'Авто'
              return (
                <button
                  key={id}
                  title={label}
                  aria-label={label}
                  aria-pressed={(p.color || '') === id}
                  onClick={() => change({ color: id || undefined })}
                >
                  <PlaceIcon point={{ ...p, color: id }} />
                </button>
              )
            })}
          </div>
          <button className="secondary" onClick={() => pick('custom')}>
            <LocateFixed size={18} />
            {p.lat == null ? 'Указать на карте' : 'Переместить на карте'}
          </button>
          {p.lat != null && p.lng != null && (
            <small>
              {p.lat.toFixed(6)}, {p.lng.toFixed(6)}
            </small>
          )}
          <small>
            {scope === 'family'
              ? 'Оба участника увидят это место на карте.'
              : 'Точка видна только вам. При создании миссии её место станет общим.'}
          </small>
          {edit.existing && (
            <button
              className="danger"
              disabled={busy}
              onClick={() =>
                confirm === p.id
                  ? save({ points: group.points.filter((q) => q.id !== p.id) }, () => locate(null))
                  : setConfirm(p.id)
              }
            >
              <Trash2 size={18} />
              {confirm === p.id ? 'Да, убрать с карты' : 'Удалить точку'}
            </button>
          )}
        </div>
        <div className="foot">
          <button
            className="primary"
            disabled={!p.name.trim() || p.lat == null || busy}
            onClick={() => {
              if (p.lat == null || p.lng == null) return
              const saved = { ...p, lat: p.lat, lng: p.lng }
              const points = edit.existing
                ? group.points.map((q) => (q.id === p.id ? saved : q))
                : [...group.points, saved]
              save({ points }, () => go({ ...saved, scope, custom: true }))
            }}
          >
            <Check />
            Сохранить место
          </button>
        </div>
      </>
    )
  return (
    <>
      <Header title="Важные места" back={back} />
      <div className="scroll favoriteList">
        <button
          className="greenPlaces"
          role="switch"
          aria-checked={data.favorites.personal.greenSpaces !== false}
          disabled={busy}
          onClick={() =>
            run('favorites', {
              ...data.favorites.personal,
              scope: 'personal',
              greenSpaces: data.favorites.personal.greenSpaces === false,
            })
          }
        >
          <TypeIcon type="walk" size={22} />
          <span>
            Парки, скверы и аллеи<small>Выделять на моей карте</small>
          </span>
          <i />
        </button>
        <Visibility scope={scope} change={changeScope} />
        <small>
          {scope === 'family' ? 'Общие для вас двоих.' : 'Личные точки и названия видите только вы.'} На карте
          показываем оба списка.
        </small>
        <div className="sectionTitle">
          <h3>Свои точки</h3>
          <button onClick={() => locate(favoritePoint(null, scope))}>
            <Plus size={18} />
            Добавить
          </button>
        </div>
        {group.points.map((p) => (
          <div className="placeRow" key={p.id}>
            <button onClick={() => go({ ...p, scope, custom: true })}>
              <PlaceIcon point={p} />
              <span>
                {p.name}
                <small>{p.address || 'Показать на карте'}</small>
              </span>
            </button>
            <button
              className="round"
              aria-label={'Изменить ' + p.name}
              onClick={() => locate(favoritePoint({ ...p, custom: true }, scope, group.version))}
            >
              <Pencil size={17} />
            </button>
          </div>
        ))}
        {!group.points.length && <small>Точку можно добавить и прямо с карты.</small>}
        <h3>Названия и сети</h3>
        <small>Эти места видны издалека, если есть в данных карты.</small>
        <div className="add">
          <input
            aria-label="Название сети"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Название сети"
            maxLength={70}
            onKeyDown={(e) => {
              if (e.key === 'Enter') addName()
            }}
          />
          <button
            disabled={busy || !name.trim()}
            aria-label={renaming ? 'Сохранить название' : 'Добавить название'}
            onClick={addName}
          >
            {renaming ? <Check /> : <Plus />}
          </button>
          {renaming && (
            <Close
              onClick={() => {
                setRenaming(null)
                setName('')
              }}
            />
          )}
        </div>
        {group.names.map((n, i) => (
          <div className="placeRow" key={n}>
            <button
              title="Переименовать"
              onClick={(e) => {
                setName(n)
                setRenaming(n)
                e.currentTarget.closest('.scroll')?.querySelector('input')?.focus()
              }}
            >
              <span>{n}</span>
              <Pencil size={14} />
            </button>
            <Close
              label={'Убрать ' + n}
              onClick={() => {
                if (!busy)
                  save({ names: group.names.filter((_, k) => k !== i) }, () => {
                    setName('')
                    setRenaming(null)
                  })
              }}
            />
          </div>
        ))}
      </div>
    </>
  )
}

export function PlaceMenu({
  point,
  update,
  back,
  busy,
  picking,
  usePoint,
  addPoint,
  missions,
  show,
  enterHome,
}: {
  point: Place
  update: (p: Place) => void
  back: Action
  busy: boolean
  picking: boolean
  usePoint: Action
  addPoint: Action
  missions: Mission[]
  show: (m: Mission) => void
  enterHome: Action | null
}) {
  const [rename, setRename] = useState(false)
  const p = point
  return (
    <>
      <div className="venueHead">
        {rename || picking ? (
          <input
            aria-label="Название места"
            maxLength={180}
            value={p.name}
            onFocus={(e) => e.target.select()}
            onChange={(e) => update({ ...p, name: e.target.value })}
          />
        ) : (
          <button title="Изменить название" onClick={() => setRename(true)}>
            <h2>{p.name}</h2>
            <Pencil size={14} />
          </button>
        )}
        <Close onClick={back} />
      </div>
      <div className="scroll venueBody">
        <small>{p.address || p.info || p.lat.toFixed(5) + ', ' + p.lng.toFixed(5)}</small>
        {!picking &&
          missions.map((m) => (
            <button className="indoorTask" key={m.id} onClick={() => show(m)}>
              <TypeIcon type={missionIcon(m)} size={19} />
              <span>
                {m.title}
                <small>
                  {m.inside && m.inside.label + ' · '}
                  {momentText(m.due)}
                </small>
              </span>
              <ChevronRight size={17} />
            </button>
          ))}
        {(!picking || enterHome) && (
          <div className="placeActions">
            {enterHome ? (
              <button onClick={enterHome}>
                <House size={16} />
                План дома
              </button>
            ) : (
              <button onClick={addPoint}>
                {p.custom ? <Pencil size={16} /> : <MapPinPlus size={16} />}
                {p.custom ? 'Изменить место' : 'В важные'}
              </button>
            )}
            {!picking && (
              <a target="_blank" rel="noreferrer" href={yandex(p)}>
                <Navigation size={16} />
                Маршрут
              </a>
            )}
          </div>
        )}
      </div>
      <div className="foot">
        <button className="primary" disabled={!p.name.trim() || busy} onClick={usePoint}>
          {picking ? <Check size={19} /> : <Plus size={19} />}
          {picking ? 'Выбрать место' : missions.length ? 'Ещё миссия здесь' : 'Создать здесь миссию'}
        </button>
      </div>
    </>
  )
}
