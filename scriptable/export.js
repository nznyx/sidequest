// Build an importable file locally. Keep instance addresses out of the public script.
import { readFileSync, writeFileSync } from 'node:fs'

const address = process.argv[2] || ''
if (address && (new URL(address).origin !== address || !address.startsWith('https://'))) {
  throw Error('Укажите HTTPS-адрес без пути, например https://example.org')
}
const source = readFileSync(new URL('./Sidequest.js', import.meta.url), 'utf8')
const file = {
  name: 'Sidequest',
  icon: { color: 'pink', glyph: 'heart' },
  always_run_in_app: false,
  share_sheet_inputs: [],
  script: source.replace("const defaultServer = ''", () => 'const defaultServer = ' + JSON.stringify(address)),
}
writeFileSync(new URL('./Sidequest.scriptable', import.meta.url), JSON.stringify(file, null, 2) + '\n')
