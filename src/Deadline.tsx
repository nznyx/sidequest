import React, { useLayoutEffect, useRef, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, Clock3 } from 'lucide-react'
import { Close } from './shared.tsx'

const pad = (n: number) => String(n).padStart(2, '0')
const dayLabel = (d: Date) => d.toLocaleDateString('ru', { day: 'numeric', month: 'long', year: 'numeric' })

function Calendar({ selected, onPick }: { selected: Date | null; onPick: (day: Date) => void }) {
  const [month, setMonth] = useState(() => {
    const start = selected && +selected > Date.now() ? selected : new Date()
    return new Date(start.getFullYear(), start.getMonth(), 1)
  })
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const date = (day: number, offset = 0) => new Date(month.getFullYear(), month.getMonth() + offset, day)
  const count = date(0, 1).getDate()
  return (
    <div className="dueCalendar">
      <div className="dueMonth">
        <button aria-label="Предыдущий месяц" disabled={month <= today} onClick={() => setMonth(date(1, -1))}>
          <ChevronLeft size={20} />
        </button>
        <strong aria-live="polite">
          {month.toLocaleDateString('ru', { month: 'long', year: 'numeric' })}
        </strong>
        <button aria-label="Следующий месяц" onClick={() => setMonth(date(1, 1))}>
          <ChevronRight size={20} />
        </button>
      </div>
      <div className="dueDays">
        {['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map((day) => (
          <span key={day}>{day}</span>
        ))}
        {Array.from({ length: count }, (_, i) => {
          const day = date(i + 1)
          return (
            <button
              key={i}
              style={i === 0 ? { gridColumnStart: ((month.getDay() + 6) % 7) + 1 } : undefined}
              aria-label={dayLabel(day)}
              aria-current={+day === +today ? 'date' : undefined}
              aria-pressed={day.toDateString() === selected?.toDateString()}
              disabled={day < today}
              onClick={() => onPick(day)}
            >
              {i + 1}
            </button>
          )
        })}
      </div>
    </div>
  )
}

function Wheel({
  label,
  value,
  max,
  onPick,
}: {
  label: string
  value: number
  max: number
  onPick: (value: number) => void
}) {
  const wheel = useRef<HTMLDivElement>(null)
  const typed = useRef<{ at: number; digit: number } | null>(null)
  const height = () => (wheel.current!.firstElementChild as HTMLElement).offsetHeight
  // Only align on mount. Repositioning on every scroll event would interrupt touch inertia.
  useLayoutEffect(() => {
    wheel.current!.scrollTop = value * height()
  }, [])
  function pick(n: number) {
    wheel.current!.scrollTop = n * height()
    onPick(n)
  }
  function keyDown(e: React.KeyboardEvent) {
    const steps: Record<string, number> = {
      ArrowUp: -1,
      ArrowDown: 1,
      PageUp: -5,
      PageDown: 5,
      Home: -max,
      End: max,
    }
    const step = steps[e.key]
    if (step !== undefined) {
      typed.current = null
      pick(Math.max(0, Math.min(max, value + step)))
    } else if (/^\d$/.test(e.key) && !e.metaKey && !e.ctrlKey) {
      const first = typed.current
      const pair = first && e.timeStamp - first.at < 1200 ? first.digit * 10 + Number(e.key) : Infinity
      typed.current = pair <= max ? null : { digit: Number(e.key), at: e.timeStamp }
      pick(pair <= max ? pair : Number(e.key))
    } else return
    e.preventDefault()
  }
  return (
    <div
      className="dueWheel"
      ref={wheel}
      role="spinbutton"
      tabIndex={0}
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={max}
      onKeyDown={keyDown}
      onScroll={(e) => {
        const n = Math.min(max, Math.max(0, Math.round(e.currentTarget.scrollTop / height())))
        if (n !== value) onPick(n)
      }}
    >
      {Array.from({ length: max + 1 }, (_, n) => (
        <div key={n} aria-hidden="true" className={value === n ? 'chosen' : ''} onClick={() => pick(n)}>
          {pad(n)}
        </div>
      ))}
    </div>
  )
}

export default function Deadline({
  due,
  onChange,
}: {
  due: number | null
  onChange: (value: number | null) => void
}) {
  const [panel, setPanel] = useState<'time' | 'date' | null>(null)
  const [autoDay, setAutoDay] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const selected = new Date(due ?? Date.now() + 3600000)
  const time = pad(selected.getHours()) + ':' + pad(selected.getMinutes())
  useLayoutEffect(() => {
    if (panel) box.current!.scrollIntoView({ block: 'nearest' })
  }, [panel])
  function toggle(next: 'date' | 'time') {
    setAutoDay(!due && next === 'time')
    if (!due && next === 'time') onChange(selected.setSeconds(0, 0))
    setPanel(next === panel ? null : next)
  }
  function chooseDay(day: Date) {
    day.setHours(selected.getHours(), selected.getMinutes())
    if (!due && +day <= Date.now()) day.setHours(23, 59)
    setAutoDay(false)
    onChange(+day)
    setPanel('time')
  }
  function chooseTime(hour: number, minute: number) {
    const day = autoDay ? new Date() : new Date(selected)
    day.setHours(hour, minute, 0, 0)
    if (autoDay && +day <= Date.now()) day.setDate(day.getDate() + 1)
    onChange(+day)
  }
  function finish(value: number | null) {
    onChange(value)
    setPanel(null)
  }
  return (
    <>
      <div className="chips">
        {[
          [30, 'Через 30 мин'],
          [60, 'Через час'],
          [180, 'Через 3 ч'],
        ].map(([min, label]) => (
          <button
            key={min}
            onClick={() => finish(new Date(Date.now() + Number(min) * 60000).setSeconds(0, 0))}
          >
            {label}
          </button>
        ))}
      </div>
      <div
        className="deadline"
        ref={box}
        onKeyDown={(e) => {
          if (panel && e.key === 'Escape') {
            e.stopPropagation()
            setPanel(null)
          }
        }}
      >
        <div className="dueFields">
          <button aria-expanded={panel === 'date'} onClick={() => toggle('date')}>
            <CalendarDays size={18} />
            {due
              ? selected.toLocaleDateString('ru', { day: 'numeric', month: 'short', year: 'numeric' })
              : 'Выбрать дату'}
          </button>
          <button aria-expanded={panel === 'time'} onClick={() => toggle('time')}>
            <Clock3 size={18} />
            {due ? time : 'Время'}
          </button>
          {due && <Close label="Без срока" onClick={() => finish(null)} />}
        </div>
        {panel === 'date' && <Calendar selected={due ? selected : null} onPick={chooseDay} />}
        {panel === 'time' && (
          <div className="dueTime">
            <div className="wheelLabels">
              <span>Часы</span>
              <span>Минуты</span>
            </div>
            <div className="dueWheels">
              <Wheel
                label="Часы"
                value={selected.getHours()}
                max={23}
                onPick={(h) => chooseTime(h, selected.getMinutes())}
              />
              <b>:</b>
              <Wheel
                label="Минуты"
                value={selected.getMinutes()}
                max={59}
                onPick={(m) => chooseTime(selected.getHours(), m)}
              />
            </div>
            <button className="timeDone" onClick={() => setPanel(null)}>
              Готово
            </button>
          </div>
        )}
      </div>
    </>
  )
}
