import type { SetValue, Action, Place, State, Attachment, Mission, Draft, Plan, Sky } from './types.ts'
import React, { useRef, useState } from 'react'
import {
  Heart,
  Paperclip,
  Pencil,
  House,
  PanelRightOpen,
  PanelRightClose,
  LoaderCircle,
  UsersRound,
  Check,
  ChevronRight,
  MapPin,
  Clock3,
  Plus,
  History,
  ListChecks,
  RotateCcw,
  Navigation,
  Trash2,
  Bell,
  Sparkles,
  CheckCheck,
  Target,
} from 'lucide-react'
import Deadline from './Deadline.tsx'
import { Preview } from './Snapshot.tsx'
import { actionFor, roomTarget } from '../server/plan.ts'
import { yandex } from './places.ts'
import { Photo, Documents } from './Photo.tsx'
import { types, TypeIcon, missionIcon, slots, Close, momentText, Warmth } from './shared.tsx'

export function Board({
  data,
  history,
  setHistory,
  peek,
  setPeek,
  open,
  create,
  profile,
}: {
  data: State
  history: boolean
  peek: boolean
  setHistory: SetValue<boolean>
  setPeek: SetValue<boolean>
  open: (m: Mission) => void
  create: Action
  profile: Action
}) {
  const { missions, user, users } = data
  const active = missions.filter((m) => !m.finished).sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity))
  const list = history ? missions.filter((m) => m.finished) : active
  const start = useRef(0)
  return (
    <>
      <button
        className="handle"
        aria-label={peek ? 'Развернуть список' : 'Свернуть список'}
        onClick={() => setPeek(!peek)}
        onTouchStart={(e) => {
          start.current = e.touches[0].clientY
        }}
        onTouchEnd={(e) => {
          const dy = e.changedTouches[0].clientY - start.current
          if (Math.abs(dy) > 15) setPeek(dy > 0)
        }}
      >
        <i />
      </button>
      <div className="heading">
        <h1>
          Миссии <span className="count">{active.length}</span>
        </h1>
        <button
          className={'history' + (history ? ' selected' : '')}
          onClick={() => {
            setHistory(!history)
            setPeek(false)
          }}
        >
          {history ? <ListChecks size={17} /> : <History size={17} />}
          {history ? 'Активные' : 'История'}
        </button>
      </div>
      <div className="scroll missionList" key={String(history)}>
        {history && <h3>Выполненные</h3>}
        {!list.length && (
          <div className="empty">
            {history ? <CheckCheck size={36} /> : <Target size={36} />}
            <h2>{history ? 'История пока пуста' : 'Какие планы?'}</h2>
            <p>
              {history
                ? 'Здесь можно будет повторить выполненные миссии.'
                : 'Выберите место на карте или создайте миссию для близкого человека.'}
            </p>
            {!history && !data.places.home && (
              <button className="history" onClick={profile}>
                <MapPin size={16} />
                Указать дом и работу
              </button>
            )}
          </div>
        )}
        {list.map((m) => {
          const mine = m.assignee === user
          const person = users.find((u) => u.id === m.assignee)
          const role = m.together
            ? 'Вместе'
            : mine
              ? m.author === m.assignee
                ? 'Для себя'
                : 'Мне'
              : person!.name
          return (
            <button className="row" key={m.id} onClick={() => open(m)}>
              <div className={'tile ' + m.type}>
                <TypeIcon type={missionIcon(m)} size={25} />
              </div>
              <div className="rowContent">
                <strong>{m.title}</strong>
                <div className="line">
                  <MapPin />
                  {m.inside?.label || m.place?.name || 'Без места'}
                  {m.items.length > 0 && (
                    <span className="progress">
                      <ListChecks />
                      {m.items.filter((i) => i.done).length}/{m.items.length}
                    </span>
                  )}
                </div>
                <div className={'line time ' + (!history && m.due && m.due < Date.now() ? 'late' : '')}>
                  {history ? <Check /> : <Clock3 />}
                  {momentText(m.finished || m.due)}
                </div>
                <div className="relation">
                  <i className={'status ' + m.status} />
                  {m.finished ? 'Готово' : 'В работе'}
                  <span>·</span>
                  {role}
                  {(!!m.photo || !!m.documents.length) && <Paperclip size={14} aria-label="Есть вложение" />}
                  <Warmth value={m.warmth} size={16} />
                </div>
              </div>
              <ChevronRight className="chevron" size={18} />
            </button>
          )
        })}
      </div>
      <div className="foot">
        <button className="primary" onClick={() => create()}>
          <Plus size={22} strokeWidth={2.6} />
          Новая миссия
        </button>
      </div>
    </>
  )
}

export function Header({
  title,
  back,
  children,
}: {
  title: React.ReactNode
  back: Action
  children?: React.ReactNode
}) {
  return (
    <div className="heading">
      <h2>{title}</h2>
      {children}
      <Close onClick={back} />
    </div>
  )
}

export function Details({
  data,
  m,
  back,
  act,
  repeat,
  edit,
  go,
  busy,
  changePhoto,
  changeDocument,
  another,
  sky,
  plan,
}: {
  data: State
  m: Mission
  back: Action
  act: (action: string, index?: number) => void
  repeat: (m: Mission) => void
  edit: Action
  go: Action
  busy: boolean
  changePhoto: (photo: string | null) => void
  changeDocument: (patch: { add: Attachment } | { remove: number }) => void
  another: Action
  sky: Sky
  plan?: Plan | null
}) {
  const [confirm, setConfirm] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const filesLabel = m.photo || m.documents.length ? 'Изменить вложения' : 'Добавить вложения'
  const cancelLabel = confirm ? 'Да, отменить миссию' : 'Отменить миссию'
  const mine = m.together || m.assignee === data.user
  const author = m.author === data.user
  const left = m.items.filter((i) => !i.done && !i.optional).length
  const name = (id: number) => data.users.find((u) => u.id === id)!.name
  return (
    <>
      <div className={'missionCover ' + m.type}>
        <div className="missionBadge">
          <TypeIcon type={missionIcon(m)} size={26} />
        </div>
        <div className="coverText">
          <h2>{m.title}</h2>
          <small>
            {m.finished ? 'Миссия выполнена' : 'В работе'}
            {missionIcon(m) !== 'home' && ' · ' + types[m.type].label}
          </small>
        </div>
        <Close onClick={back} />
      </div>
      <div className="scroll details">
        <div className="detailsIntro">
          <Warmth value={m.warmth} />
          <p className="participants">
            {m.together ? (
              <>
                <UsersRound size={17} />
                {name(m.author)} и {name(m.assignee)}
              </>
            ) : m.author === m.assignee ? (
              name(m.author) + ' · Для себя'
            ) : (
              <>
                <span>Автор {name(m.author)}</span>
                <span>Берёт {name(m.assignee)}</span>
              </>
            )}
          </p>
        </div>
        {m.inside && (
          <div className="insideInfo">
            {m.inside.level} этаж · {m.inside.label}
          </div>
        )}
        {m.note && <div className="note">{m.note}</div>}
        {m.place && (
          <div className="location">
            <button onClick={go}>
              <MapPin size={20} />
              {m.place.name}
            </button>
            <a target="_blank" rel="noreferrer" href={yandex(m.place)}>
              <Navigation size={17} />
              Маршрут
            </a>
          </div>
        )}
        {m.place?.address && m.place.address !== m.place.name && (
          <small className="address">{m.place.address}</small>
        )}
        <div className="info">
          <Clock3 size={19} />
          {m.finished ? 'Готово · ' : m.due && m.together ? 'Встреча · ' : ''}
          {momentText(m.finished || m.due)}
        </div>
        {data.bot && !m.finished && m.reminder && m.reminder > Date.now() && (
          <div className="info">
            <Bell size={19} />
            Напоминание · {momentText(m.reminder)}
          </div>
        )}
        {[false, true].map(
          (optional) =>
            m.items.some((i) => i.optional === optional) && (
              <section key={String(optional)}>
                <h3>{optional ? 'Если будет' : 'Обязательно'}</h3>
                {m.items.map(
                  (item, index) =>
                    item.optional === optional && (
                      <button
                        className={'item ' + (item.done ? 'done' : '')}
                        key={index}
                        disabled={!mine || !!m.finished || busy}
                        role="checkbox"
                        aria-checked={item.done}
                        onClick={() => act('toggle', index)}
                      >
                        <span>{item.done && <Check size={17} />}</span>
                        {item.name}
                      </button>
                    ),
                )}
              </section>
            ),
        )}
        {!m.finished && (
          <button className="secondary editMission" disabled={busy} onClick={edit}>
            <Pencil size={16} />
            Редактировать миссию
          </button>
        )}
        <div className="taskTools">
          {(m.place || m.inside) && (
            <button className="another" onClick={another}>
              <Plus size={18} />
              Ещё миссия здесь
            </button>
          )}
          {!m.finished && (author || mine) && (
            <button
              className="fileDisclosure"
              aria-label={filesLabel}
              title={filesLabel}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              <Paperclip size={18} />
            </button>
          )}
          <Preview mission={m} sky={sky} plan={plan} timeZone={data.timeZone} bot={data.bot} />
          {author && !m.finished && (
            <button
              className="danger"
              disabled={busy}
              title={cancelLabel}
              aria-label={cancelLabel}
              onClick={() => (confirm ? act('cancel') : setConfirm(true))}
            >
              <Trash2 size={17} />
              {confirm && cancelLabel}
            </button>
          )}
        </div>
        {!m.finished && (m.photo || m.documents.length > 0 || expanded) ? (
          <div className="missionFiles">
            {(!!m.photo || expanded) && (
              <Photo
                key={m.id + '-' + m.photo}
                mission={m}
                editable={(author || mine) && expanded}
                onChange={changePhoto}
                busy={busy}
                demo={data.demo}
              />
            )}
            <Documents
              files={m.documents}
              editable={(author || mine) && expanded}
              onChange={changeDocument}
              busy={busy}
            />
          </div>
        ) : null}
      </div>
      <div className="foot">
        {m.finished ? (
          <button className="primary" onClick={() => repeat(m)}>
            <RotateCcw size={19} />
            Повторить миссию
          </button>
        ) : !mine ? (
          <button className="secondary" onClick={back}>
            К списку миссий
          </button>
        ) : (
          <button className="primary" disabled={busy || left > 0} onClick={() => act('finish')}>
            <Check />
            {left ? 'Осталось обязательных · ' + left : 'Завершить миссию'}
          </button>
        )}
      </div>
    </>
  )
}

export function newDraft(
  data: State,
  previous?: Mission | null,
  place?: Place | null,
  type = 'coffee',
  inside = previous?.inside,
): Draft {
  if (!inside || inside.version !== data.layout.version) inside = null
  if (inside?.object) {
    const { room, object } = roomTarget(data.layout.plan, inside)
    if (object?.type === 'coffeeMachine' && type === 'other') type = 'coffee'
    if (!actionFor(object)) inside = room ? { ...inside, object: null, label: room.name } : null
  }
  return {
    type,
    title: (type === 'parcel' && types.parcel.ideas[place?.name || '']) || types[type].title,
    note: '',
    place,
    inside,
    documents: [],
    warmth: 2,
    items: [],
    together: !!types[type].together && data.users.length === 2,
    list: !!types[type].list,
    lead: types[type].lead,
    assignee: data.users.find((u) => u.id !== data.user)?.id ?? data.user,
    ...(previous && {
      type: previous.type,
      title: previous.title,
      note: previous.note,
      place: previous.place,
      warmth: previous.warmth,
      items: previous.items.map(({ name, optional }) => ({ name, optional })),
      lead: previous.due ? previous.lead : types[previous.type].lead,
      assignee: previous.together
        ? (data.users.find((u) => u.id !== data.user)?.id ?? data.user)
        : previous.assignee,
      together: !!previous.together,
      list: !!previous.items.length,
    }),
    due: null,
  }
}
export function editDraft(data: State, m: Mission): Draft {
  return {
    ...newDraft(data, m),
    author: m.author,
    assigneeLocked: m.assigneeLocked,
    assignee: m.assignee,
    id: m.id,
    version: m.version,
    inside: m.inside,
    items: m.items.map(({ name, optional }, original) => ({ name, optional, original })),
    due: m.due,
    originalDue: m.due,
    leadChanged: true,
    whoChanged: true,
  }
}

const leadText = (n: number) =>
  (({ 60: '1 ч', 120: '2 ч', 1440: '1 день' }) as Record<number, string>)[n] || n + ' мин'

export function Editor({
  data,
  draft: d,
  setDraft,
  back,
  pick,
  submit,
  busy,
  chooseRoom,
  docked,
  toggleDock,
  capturing,
}: {
  data: State
  draft: Draft
  setDraft: SetValue<Draft | null>
  back: Action
  pick: Action
  submit: (draft: Draft) => void
  busy: boolean
  chooseRoom: Action
  docked: boolean
  toggleDock: Action
  capturing: boolean
}) {
  const [processing, setProcessing] = useState(false)
  const item = d.unsaved || ''
  const partner = data.users.find((u) => u.id !== (d.author ?? data.user))
  const { room, object } = roomTarget(data.layout.plan, d.inside)
  const current =
    room && d.type === 'other'
      ? {
          ...types.other,
          tip: 'Что учесть дома?',
          ideas: {
            ...(object && actionFor(object) && { [object.name]: actionFor(object) }),
            Уборка: 'Навести порядок · ' + room.name,
            Пол: 'Помыть пол · ' + room.name,
            Пыль: 'Вытереть пыль · ' + room.name,
          },
        }
      : types[d.type]
  const optional = !!d.optional
  const itemField = useRef<HTMLInputElement>(null)
  const change = (patch: Partial<Draft>) => setDraft((prev) => prev && { ...prev, ...patch })
  const { due } = d
  const past = !!due && due !== d.originalDue && due <= Date.now()
  const stale = !!d.id && data.missions.find((m) => m.id === d.id)?.version !== d.version
  const short = due && d.lead && due - Date.now() <= d.lead * 60000
  function add() {
    if (!item.trim() || d.items.length >= 60) return
    change({ items: [...d.items, { name: item.trim(), optional }], unsaved: '' })
    itemField.current?.focus()
  }
  function send() {
    const items = [...d.items, ...(item.trim() ? [{ name: item.trim(), optional }] : [])]
    submit({ ...d, items, lead: data.bot && due ? d.lead : null })
  }
  return (
    <>
      <div className="heading">
        <div className="editorTitle">
          <h2>{d.id ? 'Изменить миссию' : 'Новая миссия'}</h2>
          <button onClick={d.inside ? chooseRoom : pick}>
            {d.inside ? <House size={14} /> : <MapPin size={14} />}
            <span>{d.inside?.label || d.place?.name || 'Добавить место'}</span>
            <ChevronRight size={14} />
          </button>
        </div>
        {!d.inside && (
          <button
            className="round dockEditor"
            aria-label={docked ? 'Вернуть к месту' : 'Закрепить сбоку'}
            onClick={toggleDock}
          >
            {docked ? <PanelRightClose size={19} /> : <PanelRightOpen size={19} />}
          </button>
        )}
        <Close onClick={back} />
      </div>
      <div className="scroll editor">
        <div className="presets">
          {Object.entries(types).map(([key, { label }]) => (
            <button
              key={key}
              aria-pressed={d.type === key}
              className={key + (d.type === key ? ' selected' : '')}
              onClick={() => {
                change({
                  type: key,
                  title:
                    !d.title ||
                    d.title === types[d.type].title ||
                    Object.values(current.ideas).includes(d.title)
                      ? types[key].title
                      : d.title,
                  lead: d.leadChanged ? d.lead : types[key].lead,
                  list: !!(types[key].list || d.items.length || item.trim()),
                  together: d.whoChanged ? d.together : !!(partner && types[key].together),
                  assignee: d.whoChanged ? d.assignee : (partner?.id ?? data.user),
                })
              }}
            >
              <TypeIcon type={d.inside && key === 'other' ? 'home' : key} size={22} />
              {d.inside && key === 'other' ? 'Дома' : label}
            </button>
          ))}
        </div>
        {!d.id && data.frequent.some((g) => g.mission.type === d.type) && (
          <section className="often">
            <h3>
              <Sparkles size={16} />
              Как обычно
            </h3>
            {data.frequent
              .filter((g) => g.mission.type === d.type)
              .map(({ mission: m, count }) => (
                <button
                  key={m.id}
                  onClick={() => {
                    const template = newDraft(data, m)
                    setDraft({
                      ...template,
                      due,
                      place: d.inside ? null : d.place || m.place,
                      inside: d.place ? null : d.inside || template.inside,
                      documents: d.documents,
                      photo: d.photo,
                    })
                  }}
                >
                  {m.title}
                  {m.place && ' · ' + m.place.name}
                  <small>×{count}</small>
                </button>
              ))}
          </section>
        )}
        <label>
          Что сделать
          <input
            maxLength={90}
            placeholder="Название миссии"
            value={d.title}
            onChange={(e) => change({ title: e.target.value })}
          />
        </label>
        <div className="chips ideas">
          {Object.entries(current.ideas).map(([label, title]) => (
            <button
              key={label}
              aria-pressed={d.title === title}
              onClick={() =>
                change({
                  title,
                  ...(!d.whoChanged && d.type === 'food' && { together: !!partner && label !== 'С собой' }),
                })
              }
            >
              {label}
            </button>
          ))}
        </div>
        <Warmth value={d.warmth} onChange={(warmth) => change({ warmth })} />
        <label>
          Подробности
          <textarea
            rows={2}
            placeholder={current.tip}
            value={d.note}
            maxLength={800}
            onChange={(e) => change({ note: e.target.value })}
          />
        </label>
        {!d.list && (
          <button className="addList" onClick={() => change({ list: true })}>
            <ListChecks size={18} />
            Добавить список
          </button>
        )}
        {d.list && (
          <section>
            <h3>
              Список
              {!d.items.length && !item.trim() && (
                <Close label="Скрыть список" onClick={() => change({ list: false })} />
              )}
            </h3>
            {d.items.map((i, n) => (
              <div className="buy" key={n}>
                {d.id ? (
                  <input
                    aria-label={'Пункт ' + (n + 1)}
                    value={i.name}
                    maxLength={120}
                    onChange={(e) =>
                      change({ items: d.items.map((v, k) => (n === k ? { ...v, name: e.target.value } : v)) })
                    }
                  />
                ) : (
                  <span>{i.name}</span>
                )}
                <button
                  className={i.optional ? 'maybe' : ''}
                  onClick={() =>
                    change({ items: d.items.map((v, k) => (k === n ? { ...v, optional: !v.optional } : v)) })
                  }
                >
                  {i.optional ? 'Если будет' : 'Обязательно'}
                </button>
                <Close
                  label={'Убрать ' + i.name}
                  onClick={() => change({ items: d.items.filter((_, k) => n !== k) })}
                />
              </div>
            ))}
            <div className="toggle">
              {['Обязательно', 'Если будет'].map((s, i) => (
                <button
                  key={s}
                  className={optional === !!i ? 'selected' : ''}
                  onClick={() => change({ optional: !!i })}
                >
                  {s}
                </button>
              ))}
            </div>
            <div className="add">
              <input
                ref={itemField}
                placeholder={
                  d.type === 'shopping'
                    ? 'Продукт и количество'
                    : d.type === 'pharmacy'
                      ? 'Название и количество'
                      : 'Добавить пункт'
                }
                maxLength={120}
                value={item}
                onChange={(e) => change({ unsaved: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    add()
                  }
                }}
              />
              <button
                onClick={add}
                aria-label={d.type === 'shopping' ? 'Добавить покупку' : 'Добавить пункт'}
                disabled={!item.trim() || d.items.length >= 60}
              >
                <Plus />
              </button>
            </div>
          </section>
        )}
        {!d.id ? (
          <>
            <Photo
              editable
              onLoading={setProcessing}
              draft={d.photo}
              onChange={(photo) => change({ photo })}
              demo={data.demo}
              busy={busy}
            />
            <Documents
              draft
              editable
              files={d.documents}
              busy={busy || processing}
              onChange={(documents) => change({ documents })}
              onLoading={setProcessing}
            />
          </>
        ) : (
          <small>Вложения сохранятся. Их можно изменить в карточке миссии.</small>
        )}
        <section>
          <div className="location">
            <button disabled={processing} onClick={pick}>
              <MapPin size={19} />
              {d.inside?.label || d.place?.name || 'Указать на карте'}
            </button>
            {d.place || d.inside ? (
              <Close label="Убрать место" onClick={() => change({ place: null, inside: null })} />
            ) : (
              <ChevronRight size={17} />
            )}
          </div>
          {d.place?.address && d.place.address !== d.place.name && (
            <small className="address">{d.place.address}</small>
          )}
          <div className="chips">
            {data.layout.plan && data.places.home && (
              <button onClick={chooseRoom}>
                <House size={15} />
                Комната
              </button>
            )}
            {slots(data).map((s) => {
              const place = data.places[s.id]
              if (!place) return null
              return (
                <button
                  key={s.id}
                  onClick={() => change({ inside: null, place: { ...place, name: s.label } })}
                >
                  <s.icon size={15} />
                  {s.label}
                </button>
              )
            })}
          </div>
        </section>
        <section>
          <div className="toggle who" role="group" aria-label="Кто участвует">
            {data.users.map((u) => (
              <button
                className={!d.together && d.assignee === u.id ? 'selected' : ''}
                key={u.id}
                disabled={d.assigneeLocked && d.assignee !== u.id}
                onClick={() => change({ assignee: u.id, together: false, whoChanged: true })}
              >
                {u.id === data.user ? 'Я' : u.name}
              </button>
            ))}
            {partner && (
              <button
                className={d.together ? 'selected' : ''}
                disabled={d.assigneeLocked}
                onClick={() => change({ assignee: partner.id, together: true, whoChanged: true })}
              >
                <Heart size={15} />
                Вместе
              </button>
            )}
          </div>
          {d.assigneeLocked && <small>Только автор может переназначить миссию с личными вложениями.</small>}
        </section>
        <section>
          <h3>{d.together ? 'Когда встретимся' : 'Срок'}</h3>
          <Deadline due={due} onChange={(due) => change({ due })} />
          {past && (
            <small className="danger" role="alert">
              Выберите время в будущем.
            </small>
          )}
          {data.bot && due && (
            <>
              <label>
                Напомнить в Telegram
                <select
                  value={d.lead || 0}
                  onChange={(e) => change({ lead: Number(e.target.value) || null, leadChanged: true })}
                >
                  <option value="0">Не напоминать</option>
                  {[5, 10, 15, 30, 60, 120, 1440].map((n) => (
                    <option key={n} value={n}>
                      За {leadText(n)}
                    </option>
                  ))}
                </select>
              </label>
              {!past && short && (
                <small>
                  {due - Date.now() < 120000
                    ? 'Слишком близкий срок для отдельного напоминания.'
                    : 'Напомним на середине оставшегося времени.'}
                </small>
              )}
            </>
          )}
        </section>
      </div>
      <div className="foot">
        <button
          className="primary"
          disabled={
            busy ||
            processing ||
            stale ||
            past ||
            d.items.some((i) => !i.name.trim()) ||
            !d.title.trim() ||
            (d.items.length >= 60 && !!item.trim())
          }
          onClick={send}
        >
          {stale ? (
            'Миссия изменилась. Откройте её заново'
          ) : capturing ? (
            <>
              <LoaderCircle className="spin" size={18} />
              Снимок для Telegram…
            </>
          ) : d.id ? (
            'Сохранить изменения'
          ) : (
            'Создать миссию'
          )}
        </button>
      </div>
    </>
  )
}
