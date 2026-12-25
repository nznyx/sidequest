// BM25F: combine length-normalized field frequencies before saturating once per term.
const fields = [
  [4, 0.35, (m) => m.title],
  [2.5, 0.4, (m) => [m.inside?.label, m.place?.name, m.place?.address].join(' ')],
  [2, 0.6, (m) => m.items.map((item) => item.name).join(' ')],
  [1, 0.45, (m) => m.note],
  [1, 0, (m) => m.type + ' ' + categories[m.type]],
  [0.6, 0, (m) => (m.together ? 'вместе ' + m.authorName + ' ' + m.assigneeName : m.assigneeName)],
]
const categories = {
  parcel: 'посылка пвз',
  coffee: 'кофе',
  shopping: 'покупки',
  pharmacy: 'аптека',
  food: 'еда',
  walk: 'прогулка',
  date: 'свидание',
  workout: 'тренировка',
  gift: 'подарок',
  other: '',
}

const stopWords = new Set('и в во на с со к по за от из для у о а об я мы'.split(' '))

function tokens(text) {
  const words =
    text
      ?.toLowerCase()
      .replaceAll('ё', 'е')
      .match(/[\p{L}\p{N}]+/gu) || []
  return words
    .filter((word) => !stopWords.has(word))
    .map((word) => {
      if (/^(озон[аеу]?|ozon)$/.test(word)) return 'ozon'
      if (/^(сд[еэ]к[аеу]?|cdek)$/.test(word)) return 'cdek'
      if (/^(вб|wb|вайлдберри[зс])$/.test(word)) return 'wildberries'
      // Match common Russian case endings, leaving short words and article numbers intact.
      return word.replace(
        /^([а-я]{3,}?)(иями|ами|ями|ого|ему|ому|ыми|ими|ах|ях|ов|ев|ам|ям|ом|ем|ой|ей|ую|ая|ия|ие|ий|ый|ые|ое|ю|я|а|у|е|и|ы|о|ь)$/,
        '$1',
      )
    })
}

export function searchMissions(db, query) {
  const terms = new Set(tokens(query))
  if (!terms.size) return []
  const rows = db
    .prepare(
      `
    SELECT m.id, m.version, m.details, a.name AS authorName, u.name AS assigneeName
    FROM missions m JOIN users a ON a.id=m.author JOIN users u ON u.id=m.assignee
    WHERE m.finished IS NULL ORDER BY m.id DESC`,
    )
    .all()
  const docs = rows.map(({ details, ...row }) => {
    const mission = { ...row, ...JSON.parse(details) }
    return {
      id: row.id,
      version: row.version,
      parts: fields.map(([, , read]) => tokens(read(mission))),
      score: 0,
    }
  })
  if (!docs.length) return []
  // Empty optional fields must not make one shopping item look like a long list.
  const averages = fields.map((_, i) => {
    const lengths = docs.map((d) => d.parts[i].length).filter(Boolean)
    return lengths.length ? lengths.reduce((a, b) => a + b, 0) / lengths.length : 1
  })
  const k1 = 1.2
  for (const term of terms) {
    const hits = []
    for (const doc of docs) {
      let tf = 0
      for (const [i, words] of doc.parts.entries()) {
        const [weight, b] = fields[i]
        const count = words.reduce((n, word) => n + Number(word === term), 0)
        tf += (weight * count) / (1 - b + (b * words.length) / averages[i])
      }
      if (tf) hits.push({ doc, tf })
    }
    const idf = Math.log(1 + (docs.length - hits.length + 0.5) / (hits.length + 0.5))
    for (const { doc, tf } of hits) doc.score += (idf * (k1 + 1) * tf) / (k1 + tf)
  }
  return docs
    .filter((d) => d.score > 0)
    .sort((a, b) => b.score - a.score || b.id - a.id)
    .slice(0, 10)
    .map(({ id, version }) => ({ id, version }))
}
