import type { Dispatch, SetStateAction } from 'react'
import type { Map as CityMap } from 'maplibre-gl'

export type SetValue<T> = Dispatch<SetStateAction<T>>
export type Action = () => void
export type Report = (message: string) => void
export type Run = (path: string, body: object, after?: (data: State) => void) => Promise<void>
export interface Context {
  data: State
  busy: boolean
  report: Report
  run: Run
}
export interface Place {
  name: string
  lat: number
  lng: number
  address?: string
  info?: string
  icon?: string | null
  preset?: string
  color?: string
  id?: string
  scope?: string
  custom?: boolean
  alley?: boolean
  sport?: boolean
}
export interface FavoritesLayer {
  names: Set<string>
  points: Place[]
  greenSpaces: boolean
}
export interface FavoritesGroup {
  version: number
  names: string[]
  points: Place[]
  greenSpaces?: boolean
}
export interface State {
  user: number
  users: { id: number; name: string }[]
  places: Partial<Record<string, Place>>
  layout: { version: number; plan: Plan | null }
  favorites: Record<string, FavoritesGroup>
  missions: Mission[]
  frequent: { mission: Mission; count: number }[]
  notifications: { missions: boolean; reminders: boolean }
  bot: boolean
  connected: boolean
  timeZone: string
  demo: boolean
}

export interface Selection {
  level: number
  room?: string
  object?: string | null
}
export interface Inside extends Selection {
  version: number
  room: string
  label: string
}
export interface Attachment {
  id?: number
  data?: string
  name: string
  size: number
}
export interface Item {
  name: string
  optional: boolean
  original?: number
  done?: boolean
}
export interface Task {
  title: string
  note: string
  type: string
  warmth: number
  place?: Place | null
  inside?: Inside | null
  together: boolean
  assignee: number
  assigneeLocked?: boolean
  items: Item[]
  documents: Attachment[]
  due: number | null
  lead: number | null
}
export interface Mission extends Task {
  id: number
  version: number
  author: number
  photo: 0 | 1 | false
  status: 'taken' | 'done'
  finished: number | null
  reminder: number | null
}
export type HomeMission = Mission & { inside: Inside }
export interface Draft extends Task {
  id?: number
  version?: number
  author?: number
  originalDue?: number | null
  photo?: string | null
  optional?: boolean
  unsaved?: string
  list: boolean
  leadChanged?: boolean
  whoChanged?: boolean
}
export interface Pin {
  place: Place
  key: string
  label: string
  type: string
  street?: Pin
  tasks?: Mission[]
  slot?: string
  highlight?: boolean
  places?: Place[]
  missionCount?: number
}
export interface Box {
  x: number
  y: number
  w: number
  h: number
  outline?: number[][]
}
export interface NamedBox extends Box {
  id: string
  name: string
}
export interface Furniture extends NamedBox {
  type: string
  rotation?: number
  z?: number
  finish?: string
}
export interface Opening {
  edge: number
  offset: number
  width: number
  type: string
}
export interface Room extends NamedBox {
  color: number
  objects: Furniture[]
  openings?: Opening[]
}
export interface FloorPlan {
  level: number
  rooms: Room[]
}
export interface Plan {
  schema: number
  east: number
  north: number
  angle: number
  floorHeight: number
  floors: FloorPlan[]
  home?: Place
}
export interface Part {
  room: Room
  object?: Furniture
  ring: number[][]
  base: number
  top: number
  color: string
  kind?: string
}
export interface Forecast {
  daily?: { sunrise: number[]; sunset: number[] }
  current?: { temperature_2m: number; weather_code: number; is_day: number }
  utc_offset_seconds?: number
}
export type Sky = ReturnType<typeof import('./Weather.tsx').useWeather>
export type { CityMap }

export interface MapControls {
  go?: (p: Place, zoom?: number) => void
  home?: Action
  nearbyPoints?: Place[]
  points?: Pin[]
  selectVenue?: (p?: Place | null) => void
  refreshHome?: Action
  all?: Action
  nearby?: (term: string) => Place[]
  center?: () => { lng: number; lat: number }
}
export interface TelegramApp {
  LocationManager?: {
    init(callback: Action): void
    getLocation(callback: (point?: { latitude: number; longitude: number }) => void): void
  }
  HapticFeedback?: { notificationOccurred(type: string): void }
  ready: Action
  expand: Action
  disableVerticalSwipes: Action
  setHeaderColor(color: string): void
  isVersionAtLeast(version: string): boolean
  isFullscreen: boolean
  requestFullscreen: Action
  exitFullscreen: Action
  onEvent(event: string, callback: Action): void
  offEvent(event: string, callback: Action): void
  requestWriteAccess(callback: (ok: boolean) => void): void
  initData: string
  initDataUnsafe?: { user?: { allows_write_to_pm?: boolean } }
  platform: string
  BackButton: { show: Action; hide: Action; onClick(fn: Action): void; offClick(fn: Action): void }
}
declare global {
  interface Window {
    Telegram?: { WebApp: TelegramApp }
  }
}
