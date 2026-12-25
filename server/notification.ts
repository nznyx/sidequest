import type { Task } from '../src/types.ts'
// The same snapshot can be resent on a later day. Always include an absolute
// date and use the family's bot time zone, even when the author is travelling.
export function deadlineText({ due, together }: Pick<Task, 'due' | 'together'>, timeZone = 'Europe/Moscow') {
  if (!due) return 'Без срока'
  const stamp = new Date(due).toLocaleString('ru-RU', {
    timeZone,
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  })
  return (together ? 'Встреча · ' : 'До ') + stamp
}
