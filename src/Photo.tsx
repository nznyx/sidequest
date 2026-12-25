import type { Attachment, Mission } from './types.ts'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ImagePlus,
  Image as ImageIcon,
  Paperclip,
  Download,
  Trash2,
  LoaderCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { Close } from './shared.tsx'

// Normalize camera photos and screenshots locally. Only the rendered pixels leave the device.
async function prepare(file: File) {
  if (!['image/jpeg', 'image/webp', 'image/png'].includes(file.type) || file.size > 20 * 1024 * 1024)
    throw Error('Выберите PNG, JPEG или WebP до 20 МБ.')
  const img = new Image()
  const url = URL.createObjectURL(file)
  try {
    img.src = url
    await img.decode()
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { alpha: false })!
    let scale = Math.min(1, 2048 / Math.max(img.naturalWidth, img.naturalHeight))
    while (true) {
      canvas.width = Math.max(1, Math.round(scale * img.naturalWidth))
      canvas.height = Math.max(1, Math.round(scale * img.naturalHeight))
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      const png = canvas.toDataURL('image/png').split(',')[1]
      if (png && png.length <= 2796200) return png
      if (Math.max(canvas.width, canvas.height) < 600) throw Error('Не удалось уменьшить фото.')
      scale *= 0.78
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function Photo({
  draft,
  mission,
  editable,
  onChange,
  busy,
  demo,
  onLoading,
}: {
  draft?: string | null
  mission?: Mission
  editable?: boolean
  onChange: (data: string | null) => void
  busy: boolean
  demo?: boolean
  onLoading?: (loading: boolean) => void
}) {
  const hasPhoto = mission ? mission.photo : draft
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const picker = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState(false)
  useEffect(() => {
    const el = viewport.current
    if (!el || !zoom) return
    el.scrollLeft = (el.scrollWidth - el.clientWidth) / 2
    el.scrollTop = (el.scrollHeight - el.clientHeight) / 2
  }, [zoom])
  const [image, setImage] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!image) return
    dialog.current!.showModal()
    return () => {
      if (image.startsWith('blob:')) URL.revokeObjectURL(image)
    }
  }, [image])
  async function load(file?: File) {
    setError('')
    setLoading(true)
    onLoading?.(true)
    try {
      if (file) {
        const png = await prepare(file)
        if (mounted.current) onChange(png)
      } else if (draft) setImage('data:image/png;base64,' + draft)
      else {
        const res = await fetch('/api/photos/' + mission!.id, {
          headers: { 'X-Sidequest': '1' },
          cache: 'no-store',
          signal: AbortSignal.timeout(15000),
        })
        if (!res.ok) throw Error('Вложение уже недоступно. Обновите список.')
        const blob = await res.blob()
        if (mounted.current) setImage(URL.createObjectURL(blob))
      }
    } catch (e) {
      setError(e instanceof DOMException ? 'Не удалось открыть изображение.' : (e as Error).message)
    } finally {
      setLoading(false)
      onLoading?.(false)
    }
  }
  return (
    <section className="attachments">
      {hasPhoto ? (
        <button className="viewPhoto" type="button" disabled={loading} onClick={() => load()}>
          <ImageIcon size={22} />
          Открыть изображение
        </button>
      ) : null}
      {editable && (
        <div className="photoActions">
          <input
            ref={picker}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            hidden
            aria-label="Выбрать фото"
            onChange={(e) => {
              const file = e.target.files![0]
              e.target.value = ''
              if (file) load(file)
            }}
          />
          <button disabled={busy || loading} onClick={() => picker.current!.click()}>
            <ImagePlus size={18} />
            {hasPhoto ? 'Заменить' : 'Фото или штрихкод'}
          </button>
          {hasPhoto ? (
            <button disabled={busy || loading} className="removePhoto" onClick={() => onChange(null)}>
              <Trash2 size={16} />
              Убрать
            </button>
          ) : null}
        </div>
      )}
      {loading && <LoaderCircle className="spin" />}
      {error && <small role="alert">{error}</small>}
      {editable && (
        <small>
          {demo
            ? 'В демо используйте только тестовые файлы.'
            : 'Фото видят участники миссии. Оно удалится при завершении или отмене.'}
        </small>
      )}
      {image &&
        createPortal(
          <dialog
            className="imageDialog"
            ref={dialog}
            aria-label="Фото миссии"
            onClose={() => {
              setZoom(false)
              setImage(null)
            }}
            onClick={(e) => {
              if (e.target === dialog.current) dialog.current!.close()
            }}
          >
            <Close label="Закрыть фото" onClick={() => dialog.current!.close()} />
            <button type="button" className="imageZoom" onClick={() => setZoom(!zoom)}>
              {zoom ? (
                <>
                  <ZoomOut size={20} />
                  Вписать
                </>
              ) : (
                <>
                  <ZoomIn size={20} />
                  Увеличить
                </>
              )}
            </button>
            <div className={'photoViewport' + (zoom ? ' zoomed' : '')} ref={viewport}>
              <img src={image} alt="Вложение миссии" draggable="false" />
            </div>
          </dialog>,
          document.body,
        )}
    </section>
  )
}

export function Documents({
  files = [],
  draft,
  editable,
  onChange,
  onLoading,
  busy,
}: { files?: Attachment[]; editable?: boolean; busy: boolean; onLoading?: (loading: boolean) => void } & (
  | { draft: true; onChange: (files: Attachment[]) => void }
  | { draft?: false; onChange: (patch: { add: Attachment } | { remove: number }) => void }
)) {
  const picker = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const mounted = useRef(true)
  useEffect(
    () => () => {
      mounted.current = false
    },
    [],
  )
  async function handle(action: () => Promise<void>) {
    setError('')
    setLoading(true)
    onLoading?.(true)
    try {
      await action()
    } catch (e) {
      setError((e as Error).message || 'Не удалось открыть файл.')
    } finally {
      setLoading(false)
      onLoading?.(false)
    }
  }
  async function add(file: File) {
    if (file.size > 4194304 || !file.size || !/\.(pdf|docx|xlsx|txt)$/i.test(file.name))
      throw Error('Выберите PDF, DOCX, XLSX или TXT до 4 МБ.')
    const reader = new FileReader()
    const value = await new Promise<string>((resolve, reject) => {
      reader.onload = () => resolve(String(reader.result).split(',')[1])
      reader.onerror = () => reject(Error('Не удалось прочитать файл.'))
      reader.readAsDataURL(file)
    })
    const doc = { data: value, name: file.name, size: file.size }
    if (mounted.current) draft ? onChange([...files, doc]) : onChange({ add: doc })
  }
  async function download(file: Attachment) {
    const res = await fetch('/api/documents/' + file.id, {
      headers: { 'X-Sidequest': '1' },
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
    })
    if (!res.ok) throw Error('Документ уже недоступен. Обновите список.')
    const fileURL = URL.createObjectURL(await res.blob())
    const link = document.createElement('a')
    link.href = fileURL
    link.download = file.name
    link.click()
    setTimeout(() => URL.revokeObjectURL(fileURL), 60000)
  }
  return (
    <section className="attachments documents">
      {files.map((f, i) => (
        <div key={f.id || i} className="documentRow">
          <button type="button" disabled={draft || loading} onClick={() => handle(() => download(f))}>
            {draft ? <Paperclip size={17} /> : <Download size={18} />}
            <span>
              {f.name}
              <small>{Math.ceil(f.size / 1024)} КБ</small>
            </span>
          </button>
          {editable && (
            <button
              type="button"
              aria-label={'Удалить ' + f.name}
              disabled={loading || busy}
              onClick={() =>
                draft ? onChange(files.filter((_, k) => k !== i)) : onChange({ remove: f.id! })
              }
            >
              <Trash2 size={17} />
            </button>
          )}
        </div>
      ))}
      {editable && files.length < 3 && (
        <>
          <input
            type="file"
            ref={picker}
            hidden
            aria-label="Выбрать документ"
            accept=".pdf,.txt,.docx,.xlsx"
            onChange={(e) => {
              const file = e.target.files![0]
              e.target.value = ''
              if (file) handle(() => add(file))
            }}
          />
          <div className="photoActions">
            <button type="button" disabled={busy || loading} onClick={() => picker.current!.click()}>
              <Paperclip size={18} />
              Прикрепить документ
            </button>
          </div>
          <small>
            До трёх файлов по 4 МБ. PDF, TXT, DOCX, XLSX. После завершения или отмены вложения удалятся.
          </small>
        </>
      )}
      {error && <small role="alert">{error}</small>}
    </section>
  )
}
