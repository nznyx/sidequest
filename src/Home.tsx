import type {
  Action,
  Report,
  Context,
  Selection,
  Inside,
  Mission,
  HomeMission,
  Furniture,
  Room,
  FloorPlan,
  Plan,
  CityMap,
} from './types.ts'
type Dimension = 'x' | 'y' | 'w' | 'h'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  Plus,
  BrickWall,
  Download,
  Upload,
  Pencil,
  Box,
  ImagePlus,
  Trash2,
  MapPin,
  RotateCcw,
  ChevronRight,
  PanelsTopLeft,
} from 'lucide-react'
import { Close, TypeIcon, missionIcon, momentText } from './shared.tsx'
import { MapEditor } from './MapHome.tsx'
import { Numeric, WallEditor, rotate, resize } from './PlanControls.tsx'
import { actionFor, dimensions, furniture, normalizePlan, roomTarget } from '../server/plan.ts'
import { fitsRoom, outline, signedArea } from '../server/geometry.ts'
import example from '../server/example.json'
import './home.css'

const uid = () => crypto.getRandomValues(new Uint32Array(2)).join('-')
const newRoom = (): Room => ({ id: uid(), name: 'Комната', x: 0, y: 0, w: 4, h: 3.5, color: 0, objects: [] })
export function blankPlan(): Plan {
  return {
    schema: 1,
    north: 0,
    east: 0,
    angle: 0,
    floorHeight: 3,
    floors: [{ level: 1, rooms: [newRoom()] }],
  }
}
export function FloorSwitch({
  plan,
  level,
  onLevel,
}: {
  plan: Plan
  level?: number
  onLevel: (level: number) => void
}) {
  return (
    <div className="floorSwitch">
      {plan.floors.map((f, i) => (
        <button key={i} aria-pressed={level === f.level} onClick={() => onLevel(f.level)}>
          {f.level} этаж
        </button>
      ))}
    </div>
  )
}

const area = (floor: FloorPlan) => floor.rooms.reduce((n, r) => n + Math.abs(signedArea(outline(r))), 0)

export function PlanUpload({
  load,
  error,
  profile,
}: {
  load: (p: Plan) => void
  error: Report
  profile?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  async function importFile(file: File | undefined) {
    if (!file) return
    if (file.size > 1000000) return error('Размер JSON не должен превышать 1 МБ.')
    try {
      load(normalizePlan(JSON.parse(await file.text())))
    } catch (e) {
      error(e instanceof SyntaxError ? 'В файле ошибка JSON.' : (e as Error).message)
    }
  }
  return (
    <>
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        hidden
        aria-label="Файл планировки"
        onChange={(e) => {
          importFile(e.target.files?.[0])
          e.target.value = ''
        }}
      />
      <button className={profile ? 'secondary importHome' : undefined} onClick={() => input.current!.click()}>
        <Upload size={18} />
        {profile ? 'Загрузить дом из JSON' : 'Загрузить JSON'}
      </button>
    </>
  )
}

export function Home({
  data,
  busy,
  run,
  report,
  back,
  selection,
  setSelection,
  choose,
  open,
  map,
  plan,
  editing,
  setDraft,
  picking,
  imported,
  recenter,
  homeTasks,
  setLevel,
}: Context & {
  back: Action
  selection: Selection | null
  setSelection: (s: Selection | null) => void
  choose: (s: Inside, title?: string) => void
  open: (m: Mission) => void
  map: CityMap | null
  plan: Plan
  editing: boolean
  setDraft: (p: Plan | null) => void
  picking: boolean
  imported: Plan | null
  recenter: Action
  homeTasks: HomeMission[]
  setLevel: (n: number) => void
}) {
  const [fit, setFit] = useState(false)
  const [previousHome, setPreviousHome] = useState(data.places.home ?? null)
  const [revision, setRevision] = useState(data.layout.version)
  const [dirty, setDirty] = useState(!!imported)
  const [confirm, setConfirm] = useState(false)
  const [photo, setPhoto] = useState('')
  const [objectType, setObjectType] = useState('sink')
  const [error, setError] = useState('')
  const [undo, setUndo] = useState<{ draft: Plan; selection: Selection | null } | null>(null)
  const [wall, setWall] = useState<number | null>(null)
  const [erase, setErase] = useState('')
  const home = plan.home || data.places.home
  const floor = plan.floors.find((f) => f.level === selection?.level) || plan.floors[0]
  const { room, object: item } = roomTarget(plan, { ...selection, level: floor.level })
  const object = editing || actionFor(item) ? item : null
  const picked = object || room!
  const shaping = editing && room && !object && wall !== null
  const wallProps = shaping
    ? { room, edge: Math.min(wall, outline(room).length - 1), setEdge: setWall, update }
    : null
  const photoInput = useRef<HTMLInputElement>(null)
  const assignments = homeTasks.filter((m) => m.inside.level === floor.level)
  const selected = assignments.filter(
    (m) => !room || (m.inside.room === room.id && (!object || m.inside.object === object.id)),
  )
  const target = room && {
    level: floor.level,
    room: room!.id,
    object: object?.id || null,
    version: data.layout.version,
    label: [room.name, object?.name].filter(Boolean).join(' · '),
  }
  const suggested = object ? actionFor(object) : room ? 'Навести порядок · ' + room.name : ''
  function select(selection: Selection) {
    setErase('')
    setWall(null)
    if (!editing && selection.level) setLevel(selection.level)
    setSelection(selection)
  }
  function selectLevel(level: number) {
    select({ level })
  }
  function change(next: Plan, isDrag = false) {
    if (!isDrag) setUndo({ draft: plan, selection })
    setError('')
    setDirty(true)
    setConfirm(false)
    setDraft(next)
  }
  function setFloor(patch: Partial<FloorPlan>) {
    change({ ...plan, floors: plan.floors.map((f) => (f === floor ? { ...floor, ...patch } : f)) })
  }
  function update(patch: Partial<Room & Furniture>, isDrag = false, at = selection) {
    const { room, object } = roomTarget(plan, at)
    if (!room) return
    const edited = object
      ? { ...room, objects: room.objects.map((o) => (o === object ? { ...o, ...patch } : o)) }
      : { ...room, ...patch }
    const next = { ...floor, rooms: floor.rooms.map((r) => (r === room ? edited : r)) }
    change({ ...plan, floors: plan.floors.map((f) => (f === floor ? next : f)) }, isDrag)
  }
  function addFloor() {
    const level = Math.max(...plan.floors.map((f) => f.level)) + 1
    if (level > 160 || plan.floors.length >= 10) return setError('Не более 10 этажей с номерами от 1 до 160.')
    change({ ...plan, floors: [...plan.floors, { level, rooms: [newRoom()] }] })
    selectLevel(level)
  }
  function addRoom() {
    if (floor.rooms.length >= 32) return setError('На этаже может быть до 32 комнат.')
    const { width } = dimensions(floor.rooms)
    const next = {
      ...newRoom(),
      name: 'Комната ' + (floor.rooms.length + 1),
      x: width,
    }
    setFloor({ rooms: [...floor.rooms, next] })
    select({ level: floor.level, room: next.id })
  }
  function addFurniture() {
    if (!room) return setError('Сначала выберите комнату.')
    const [name, w, h] = furniture[objectType]
    const item = {
      id: uid(),
      name,
      type: objectType,
      x: 0,
      y: 0,
      w: Math.min(w, room.w),
      h: Math.min(h, room.h),
    }
    outer: for (let y = 0.1; y + item.h <= room.h; y += 0.1)
      for (let x = 0.1; x + item.w <= room.w; x += 0.1) {
        if (!fitsRoom(room, { ...item, x, y })) continue
        if (room.objects.some((o) => x < o.x + o.w && x + item.w > o.x && y < o.y + o.h && y + item.h > o.y))
          continue
        item.x = Math.round(x * 10) / 10
        item.y = Math.round(y * 10) / 10
        break outer
      }
    if (!fitsRoom(room, item)) return setError('Нет места для предмета такой формы. Выберите другую комнату.')
    const edited = { ...room, objects: [...room.objects, item] }
    setFloor({ rooms: floor.rooms.map((r) => (r === room ? edited : r)) })
    select({ level: floor.level, room: room!.id, object: item.id })
  }
  function remove(what: string) {
    if (erase !== what) return setErase(what)
    if (what === 'floor') {
      const floors = plan.floors.filter((f) => f !== floor)
      change({ ...plan, floors })
      selectLevel(floors[0].level)
    } else if (object) {
      setFloor({
        rooms: floor.rooms.map((r) =>
          r === room ? { ...room, objects: r.objects.filter((o) => o !== object) } : r,
        ),
      })
      select({ level: floor.level, room: room!.id })
    } else {
      setFloor({ rooms: floor.rooms.filter((r) => r !== room) })
      selectLevel(floor.level)
    }
  }
  function leave() {
    if (fit) return setFit(false)
    if (editing && dirty && !confirm) return setConfirm(true)
    if (editing && data.layout.plan && data.places.home) {
      setDraft(null)
      setWall(null)
      setDirty(false)
      setConfirm(false)
      setError('')
      setUndo(null)
      setPhoto('')
      selectLevel(
        data.layout.plan.floors.find((f) => f.level === floor.level)?.level ??
          data.layout.plan.floors[0].level,
      )
      if (imported) recenter()
    } else back()
  }
  function checkPlan() {
    try {
      if (!home) throw Error('Загрузите файл с координатами дома.')
      return normalizePlan({ ...plan, home })
    } catch (e) {
      setError((e as Error).message)
      return null
    }
  }
  function save() {
    const valid = checkPlan()
    if (!valid) return
    run('layout', { version: revision, plan: valid, previousHome }, (next) => {
      setFit(false)
      setRevision(next.layout.version)
      setPreviousHome(next.places.home ?? null)
      setLevel(floor.level)
      if (object && !actionFor(object)) select({ level: floor.level, room: room!.id })
      setWall(null)
      setDraft(null)
      setPhoto('')
      setDirty(false)
      setUndo(null)
      report(plan.home ? 'Дом и планировка сохранены' : 'Планировка сохранена')
    })
  }
  function replace(next: Plan) {
    const checked = normalizePlan(next)
    if (!checked.home && !data.places.home) {
      if (!plan.home) return setError('В файле нет координат дома.')
      checked.home = plan.home
    }
    setPhoto('')
    change(checked)
    selectLevel(checked.floors[0].level)
    recenter()
  }
  function download() {
    const valid = checkPlan()
    if (!valid) return
    const url = URL.createObjectURL(new Blob([JSON.stringify(valid, null, 2)], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'sidequest-home.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  }
  useEffect(
    () => () => {
      if (photo) URL.revokeObjectURL(photo)
    },
    [photo],
  )
  useEffect(() => {
    const backEvent = () => leave()
    window.addEventListener('sidequest-home-back', backEvent)
    return () => window.removeEventListener('sidequest-home-back', backEvent)
  })
  return (
    <>
      {editing && !fit && home && (
        <MapEditor {...{ map, home, plan, floor, select, update, photo }} guide={wallProps} />
      )}
      <aside className={'panel homePanel' + (editing ? ' editing' : '')}>
        <div className="heading">
          {!editing && room && (
            <button
              type="button"
              className="round"
              onClick={() => select(object ? { level: floor.level, room: room!.id } : { level: floor.level })}
              aria-label={object ? 'К комнате' : 'Все комнаты'}
            >
              <ArrowLeft size={17} />
            </button>
          )}
          <div className="focusTitle">
            <h2>{fit ? 'Положение в доме' : editing ? 'Планировка' : picked?.name || 'Комнаты'}</h2>
            <small>
              {object
                ? room!.name
                : room
                  ? Math.abs(signedArea(outline(room))).toFixed(1) + ' м²'
                  : area(floor).toFixed(1) + ' м²'}{' '}
              · {floor.level} этаж
            </small>
          </div>
          {!editing && !picking && (
            <button
              className="round"
              aria-label="Редактировать план"
              title="Редактировать план"
              onClick={() => {
                setDraft(plan)
                recenter()
                setRevision(data.layout.version)
                setPreviousHome(data.places.home ?? null)
              }}
            >
              <Pencil size={17} />
            </button>
          )}
          {editing && undo && !fit && (
            <button
              className="round"
              aria-label="Отменить правку"
              onClick={() => {
                setDraft(undo.draft)
                setSelection(undo.selection)
                setWall(null)
                setUndo(null)
                setError('')
              }}
            >
              <RotateCcw size={17} />
            </button>
          )}
          <Close onClick={leave} />
        </div>
        <div className="scroll homeControls" key={editing ? 'editor' : picked?.id}>
          {plan.floors.length > 1 && <FloorSwitch plan={plan} level={floor.level} onLevel={selectLevel} />}

          {editing ? (
            <>
              {plan.home && (
                <div className="homeLocation">
                  <MapPin size={18} />
                  <span>
                    {plan.home.address || plan.home.name}
                    <small>
                      {plan.home.lat.toFixed(6)}, {plan.home.lng.toFixed(6)} · {plan.angle}°
                    </small>
                    {!fit && <small>При сохранении обновятся общий дом и план.</small>}
                  </span>
                </div>
              )}
              {!fit && (
                <>
                  <div className="planButtons">
                    <button onClick={addFloor}>
                      <Plus />
                      Этаж
                    </button>
                    <button onClick={addRoom}>
                      <Plus />
                      Комната
                    </button>
                  </div>
                  <div className="floorNumber">
                    <Numeric
                      label="Номер этажа"
                      value={floor.level}
                      step={1}
                      min={1}
                      max={160}
                      onChange={(level) => {
                        if (plan.floors.some((f) => f.level === level && f !== floor))
                          return setError('Такой этаж уже есть.')
                        setFloor({ level })
                        select({ ...selection, level })
                      }}
                    />
                    {plan.floors.length > 1 && (
                      <button className="danger" onClick={() => remove('floor')}>
                        <Trash2 size={16} />
                        {erase === 'floor' ? 'Точно удалить?' : 'Удалить этаж'}
                      </button>
                    )}
                  </div>
                  <label>
                    Комната
                    <select
                      value={room?.id || ''}
                      onChange={(e) => select({ level: floor.level, room: e.target.value })}
                    >
                      <option value="">Выбрать комнату</option>
                      {floor.rooms.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {room && !object && (
                    <button
                      className="secondary"
                      onClick={() => {
                        setWall(shaping ? null : 0)
                      }}
                    >
                      {shaping ? (
                        <>
                          <ArrowLeft size={17} />К комнате
                        </>
                      ) : (
                        <>
                          <BrickWall size={17} />
                          Стены и проёмы
                        </>
                      )}
                    </button>
                  )}
                  {shaping ? (
                    <WallEditor {...wallProps!} />
                  ) : (
                    room && (
                      <>
                        <div className="planButtons">
                          <select
                            aria-label="Тип предмета"
                            value={objectType}
                            onChange={(e) => setObjectType(e.target.value)}
                          >
                            {Object.entries(furniture).map(([id, [label]]) => (
                              <option key={id} value={id}>
                                {label}
                              </option>
                            ))}
                          </select>
                          <button onClick={addFurniture}>
                            <Plus />
                            Предмет
                          </button>
                        </div>
                        <div className="chips">
                          {room.objects.map((item) => (
                            <button
                              key={item.id}
                              aria-pressed={item === object}
                              onClick={() =>
                                select({
                                  level: floor.level,
                                  room: room!.id,
                                  object: item === object ? null : item.id,
                                })
                              }
                            >
                              {item.name}
                            </button>
                          ))}
                        </div>
                        <label>
                          {object ? 'Название предмета' : 'Название комнаты'}
                          <input
                            value={picked.name}
                            maxLength={40}
                            onChange={(e) => update({ name: e.target.value })}
                          />
                        </label>
                        <div className="numbers" key={picked.id}>
                          {Object.entries({
                            x: 'Слева, м',
                            y: 'Сверху, м',
                            w: 'Ширина, м',
                            h: 'Глубина, м',
                          }).map(([key, label]) => (
                            <Numeric
                              key={key}
                              value={picked[key as Dimension]}
                              label={label}
                              min={['x', 'y'].includes(key) ? 0 : object ? 0.1 : 0.5}
                              max={100}
                              onChange={(value) => update(resize(picked, key as Dimension, value))}
                            />
                          ))}
                          {object && (
                            <Numeric
                              label="Над полом, м"
                              min={0}
                              max={plan.floorHeight - 0.3}
                              value={object.z || 0}
                              onChange={(z) => update({ z })}
                            />
                          )}
                        </div>
                        <div className="planButtons">
                          <button onClick={() => update(rotate(picked, !!object))}>Повернуть 90°</button>
                          {(object || floor.rooms.length > 1) && (
                            <button className="danger" onClick={() => remove('item')}>
                              <Trash2 />
                              {erase === 'item' ? 'Точно удалить?' : 'Удалить'}
                            </button>
                          )}
                        </div>
                      </>
                    )
                  )}
                  <button
                    className="secondary"
                    onClick={() => {
                      if (checkPlan()) setFit(true)
                    }}
                  >
                    <Box size={19} />
                    Положение в доме
                  </button>
                  <div className="planButtons">
                    <PlanUpload load={replace} error={setError} />
                    <button onClick={download}>
                      <Download />
                      Скачать JSON
                    </button>
                  </div>
                  <div className="planButtons">
                    <input
                      ref={photoInput}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      hidden
                      aria-label="Подложка плана"
                      onChange={(e) => {
                        const file = e.target.files?.[0]
                        e.target.value = ''
                        if (!file) return
                        if (
                          !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
                          file.size > 20000000
                        )
                          return setError('Подложка должна быть изображением до 20 МБ.')
                        setPhoto(URL.createObjectURL(file))
                      }}
                    />
                    <button onClick={() => (photo ? setPhoto('') : photoInput.current!.click())}>
                      <ImagePlus />
                      {photo ? 'Убрать фото' : 'Фото плана'}
                    </button>
                    <button onClick={() => replace(example)}>Взять пример</button>
                  </div>
                  <small>Фото останется на устройстве.</small>
                </>
              )}
              {fit && (
                <>
                  <small>Отрицательные значения сдвигают план к западу и югу.</small>
                  <div className="numbers">
                    <Numeric
                      label="На восток, м"
                      min={-100}
                      max={100}
                      value={plan.east}
                      onChange={(east) => change({ ...plan, east })}
                    />
                    <Numeric
                      label="На север, м"
                      min={-100}
                      max={100}
                      value={plan.north}
                      onChange={(north) => change({ ...plan, north })}
                    />
                    <Numeric
                      label="Поворот, °"
                      min={-360}
                      max={360}
                      value={plan.angle}
                      onChange={(angle) => change({ ...plan, angle })}
                    />
                    <Numeric
                      label="Высота этажа, м"
                      min={2}
                      max={6}
                      value={plan.floorHeight}
                      onChange={(floorHeight) => change({ ...plan, floorHeight })}
                    />
                  </div>
                  <button className="secondary" onClick={() => setFit(false)}>
                    <PanelsTopLeft size={20} />К планировке
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              {target && !picking && (
                <button className="suggestAction" onClick={() => choose(target!, suggested || undefined)}>
                  <Plus size={19} />
                  {suggested}
                </button>
              )}

              {room && !object && (
                <div className="chips">
                  {room.objects.filter(actionFor).map((item) => (
                    <button
                      key={item.id}
                      onClick={() => select({ level: floor.level, room: room!.id, object: item.id })}
                    >
                      {item.name}
                    </button>
                  ))}
                </div>
              )}
              {!room && (
                <div className="chips">
                  {floor.rooms.map((r) => (
                    <button key={r.id} onClick={() => select({ level: floor.level, room: r.id })}>
                      {r.name}
                    </button>
                  ))}
                </div>
              )}
              {!picking &&
                selected.map((m) => (
                  <button className="indoorTask" key={m.id} onClick={() => open(m)}>
                    <TypeIcon type={missionIcon(m)} />
                    <span>
                      {m.title}
                      <small>
                        {m.inside.label} · {momentText(m.due)}
                      </small>
                    </span>
                    <ChevronRight size={17} />
                  </button>
                ))}
            </>
          )}
        </div>
        {(editing || target || picking) && (
          <div className="foot">
            {error && <p role="alert">{error}</p>}
            {confirm ? (
              <div className="planButtons">
                <button onClick={() => setConfirm(false)}>Продолжить</button>
                <button className="danger" onClick={leave}>
                  Выйти без сохранения
                </button>
              </div>
            ) : editing ? (
              <button
                className="primary"
                disabled={busy}
                onClick={save}
                title={plan.home ? 'Сохранить дом с координатами' : undefined}
              >
                <Check />
                Сохранить план
              </button>
            ) : (
              <button className="primary" disabled={!target} onClick={() => choose(target!)}>
                {picking ? <MapPin /> : <Plus />}
                {picking ? 'Выбрать место' : room ? 'Новая миссия здесь' : 'Выберите комнату'}
              </button>
            )}
          </div>
        )}
      </aside>
    </>
  )
}
