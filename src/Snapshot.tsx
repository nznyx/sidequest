import type { Mission } from './types.ts'
import { useRef, useState, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { Camera, Download, LoaderCircle } from 'lucide-react'
import { Close, api } from './shared.tsx'

export function Preview({ mission, bot }: { mission: Mission; bot: boolean }) {
  const label = bot ? 'Снимок для Telegram' : 'Снимок миссии'
  const [image, setImage] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (image) dialog.current!.showModal()
  }, [image])
  async function show() {
    setError('')
    setLoading(true)
    try {
      const { id, version } = mission
      const jpeg = await api<string>('preview', { id, version })
      setImage('data:image/jpeg;base64,' + jpeg)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }
  return (
    <>
      <button className="previewButton" aria-label={label} title={label} disabled={loading} onClick={show}>
        {loading ? <LoaderCircle className="spin" size={17} /> : <Camera size={18} />}
      </button>
      {error && <small role="alert">{error}</small>}
      {image &&
        createPortal(
          <dialog className="snapshot" ref={dialog} onClose={() => setImage(null)}>
            <img src={image} alt={label} />
            <Close onClick={() => dialog.current!.close()} />
            <a href={image} download="sidequest.jpg">
              <Download size={18} />
              Скачать снимок
            </a>
          </dialog>,
          document.body,
        )}
    </>
  )
}
