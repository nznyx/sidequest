// Bake the same Lucide symbols and unit meshes as the web map. No JS runtime on the server.
import { createServer } from 'vite'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Clock3 } from 'lucide-react'
import { writeFile } from 'node:fs/promises'
import { furniture } from './plan.ts'
import { model, isDecor } from '../src/furniture.ts'
import type { Room, Part } from '../src/types.ts'

const vite = await createServer({
  server: { middlewareMode: true, hmr: false },
  optimizeDeps: { noDiscovery: true, include: [] },
  appType: 'custom',
})
try {
  const { TypeIcon, types, HeartMark } = await vite.ssrLoadModule('/src/shared.tsx')
  const { FloorIcon } = await vite.ssrLoadModule('/src/Floor.tsx')
  const symbols: Record<string, string> = {}
  const meshes: Record<string, unknown> = {}
  const svg = (node: React.ReactElement) => renderToStaticMarkup(node).replace(/ class="[^"]*"/g, '')
  for (const type of [...Object.keys(types), 'home'])
    symbols[type] = svg(createElement(TypeIcon, { type, size: 24 }))
  symbols.clock = svg(createElement(Clock3))
  for (const value of [1, 2, 3]) symbols['heart' + value] = svg(createElement(HeartMark, { value }))
  for (const type of Object.keys(furniture)) {
    const obj = { id: type, type, name: type, x: 0, y: 0, w: 1, h: 1 }
    const parts: Part[] = []
    symbols['object-' + type] = svg(createElement(FloorIcon, { kind: type, strokeWidth: 2.25 }))
    if (isDecor(obj)) continue
    model(obj, { x: 0, y: 0 } as Room, 3, 0, parts)
    meshes[type] = parts.map(({ ring, base, top, color }) => ({ ring, base, top, color }))
  }
  const data = JSON.stringify({ symbols, meshes }, (_, x) => (typeof x === 'number' ? +x.toFixed(5) : x))
  await writeFile('backend/assets/symbols.json', data + '\n')
} finally {
  await vite.close()
}
