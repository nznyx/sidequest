import { observe } from './monitoring.js'
import { searchMissions } from './mission-search.js'
import { deadlineText } from '../../server/notification.js'
import { check } from '../../server/validation.js'

// Only local dialog state contains database IDs. Resolve a reply by the recorded
// Telegram message, never by a URL, a quoted title or a model-supplied ID.
export function replyTarget(db, chat, reply) {
  if (!reply) return
  const refs =
    reply.chat?.id === chat &&
    reply.from?.is_bot &&
    !reply.forward_origin &&
    !reply.via_bot &&
    Number.isSafeInteger(reply.message_id)
      ? db
          .prepare(
            `
      SELECT id,version FROM missions WHERE finished IS NULL AND id IN (
        SELECT mission FROM telegram_messages WHERE chat=? AND message_id=?
        UNION SELECT mission FROM telegram_actions WHERE chat=? AND message_id=?
      )`,
          )
          .all(chat, reply.message_id, chat, reply.message_id)
      : []
  // Replies to clarification questions should continue the open dialog.
  if (!refs.length && !reply.reply_markup?.inline_keyboard?.[0]?.[0]?.web_app?.url?.includes('?mission='))
    return
  return { refs, direct: true }
}

export function currentMission(db, ref) {
  const row = db
    .prepare('SELECT * FROM missions WHERE id=? AND version=? AND finished IS NULL')
    .get(ref.id, ref.version)
  check(row, 'Миссия изменилась или уже закрыта. Повторите запрос.', 409)
  return {
    ...JSON.parse(row.details),
    id: row.id,
    version: row.version,
    author: row.author,
    assignee: row.assignee,
  }
}

function results(db, lookup, users, actor) {
  const name = (id) => users.find((u) => u.id === id).name
  return lookup.refs.map((ref, index) => {
    const m = currentMission(db, ref)
    return {
      ref: index + 1,
      title: m.title,
      type: m.type,
      note: m.note,
      who: m.together ? 'together' : m.assignee === actor ? 'self' : 'partner',
      assignee: m.together ? 'Вместе' : name(m.assignee),
      due: m.due ? new Date(m.due).toISOString() : null,
      lead: m.lead,
      warmth: m.warmth,
      place: m.inside?.label || m.place?.name,
      items: m.items.map(({ name, optional, done }) => ({ name, optional, done })),
    }
  })
}

function choices(matches) {
  return matches
    .map((m) =>
      [
        m.ref + '. ' + m.title,
        m.assignee,
        m.place,
        m.due && deadlineText({ due: Date.parse(m.due) }, process.env.TZ),
      ]
        .filter(Boolean)
        .join(' · '),
    )
    .join('\n')
}

// JSON tool calls work with the same json_object-only providers as creation.
// Bound each turn to two searches and one mutation. Never persist search results.
export async function planTurn(db, parse, turns, now, directory, actor, account, lookup) {
  const text = turns.at(-1).content.trim()
  if (lookup?.direct && lookup.refs.length !== 1)
    return {
      lookup,
      plan: {
        notice: 'Не удалось связать ответ с активной миссией. Напишите её название отдельным сообщением.',
      },
    }
  if (lookup?.refs.length > 1 && /^\d+[.!]?$/.test(text)) {
    const ref = lookup.refs[parseInt(text, 10) - 1]
    if (!ref) return { lookup, plan: { question: 'Выберите номер от 1 до ' + lookup.refs.length + '.' } }
    lookup = { ...lookup, refs: [ref], selected: true }
  }
  const signal = AbortSignal.timeout(300000)
  for (let round = 0; round <= 2; round++) {
    check(account() === actor, 'Привязка Telegram изменилась. Откройте приложение заново.', 409)
    const matches = lookup && results(db, lookup, directory.users, actor)
    const context = lookup
      ? {
          ...directory.context,
          lookup: {
            query: lookup.query,
            intent: lookup.intent,
            direct: lookup.direct,
            selected: lookup.selected,
            matches,
          },
        }
      : directory.context
    const plan = await parse(turns, now, context, signal)
    if (matches?.length && lookup.intent === 'show')
      return { lookup, plan: { notice: 'Найденные миссии\n' + choices(matches) } }
    if (matches?.length > 1 && (round > 0 || plan?.tool !== 'search_missions'))
      return {
        lookup,
        plan: {
          question: 'Какую миссию вы имеете в виду? Ответьте номером или уточните название.',
          options: choices(matches),
        },
      }
    if (plan?.tool === 'search_missions') {
      const { query, intent } = plan
      if (lookup && !matches.length && (round === 2 || query === lookup.query))
        return { lookup, plan: { question: 'Не нашёл активную миссию. Как ещё она может называться?' } }
      if (
        lookup?.direct ||
        lookup?.selected ||
        (lookup?.intent && lookup.intent !== intent) ||
        typeof query !== 'string' ||
        !query.trim() ||
        query.length > 180 ||
        !['finish', 'edit', 'show'].includes(intent) ||
        round === 2
      )
        return { lookup, plan: { question: 'Уточните название миссии и что нужно сделать.' } }
      const refs = await observe('missions.search', () => searchMissions(db, query))
      lookup = { refs, query, intent }
      continue
    }
    if (!lookup) {
      if (plan?.tool) return { plan: { question: 'Какую миссию вы имеете в виду?' } }
      return { plan: plan && { question: plan.question, missions: plan.missions } }
    }
    if (!matches.length)
      return { lookup, plan: { question: 'Не нашёл активную миссию. Как ещё она может называться?' } }
    if (plan?.question) return { lookup, plan: { question: plan.question } }
    const intent = plan?.tool === 'finish_mission' ? 'finish' : plan?.tool === 'edit_mission' ? 'edit' : null
    if (!intent || (lookup.intent && lookup.intent !== intent) || plan.ref !== 1 || plan.missions)
      return { lookup, plan: { question: 'Уточните, что сделать с миссией «' + matches[0].title + '».' } }
    return { lookup, plan }
  }
}
