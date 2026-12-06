export interface ChecklistItem {
  id: string
  text: string
  aiChecked: boolean
}

function contentHash(text: string): string {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return (hash >>> 0).toString(36)
}

export function extractChecklist(md: string): { title: string; items: ChecklistItem[]; bodyWithoutChecklist: string } {
  const lines = md.split(/\r?\n/)
  const headings: { index: number; level: number; text: string }[] = []
  const fenced = new Set<number>()
  let fence = ''
  for (const [index, line] of lines.entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence || marker) {
      fenced.add(index)
      if (!fence && marker) fence = marker[1]!
      else if (marker && marker[1]![0] === fence[0] && marker[1]!.length >= fence.length && !marker[2]!.trim()) fence = ''
      continue
    }
    const atx = /^ {0,3}(#{1,6})[ \t]+(.+?)\s*#*\s*$/.exec(line)
    const bold = /^ {0,3}(?:\*\*(.+?)\*\*|__(.+?)__):?[ \t]*$/.exec(line)
    if (atx) headings.push({ index, level: atx[1]!.length, text: atx[2]! })
    else if (bold) headings.push({ index, level: 0, text: bold[1] ?? bold[2]! })
  }

  const items: ChecklistItem[] = []
  const counts = new Map<string, number>()
  const removed = new Set<number>()
  let title = ''
  for (const [position, heading] of headings.entries()) {
    const name = heading.text.trim().replace(/^(?:\*\*|__)|(?:\*\*|__)(?=:?$)/g, '').replace(/:$/, '')
    if (!/^(verification checklist|pre[- ]submission checklist)$/i.test(name)) continue
    const end = headings.slice(position + 1).find((next) => next.level <= heading.level || heading.level === 0)?.index ?? lines.length
    const before = items.length
    for (let index = heading.index + 1; index < end; index++) {
      if (fenced.has(index)) continue
      const item = /^[ \t]*(?:[-*]|\d+[.)])[ \t]+(?:\[([ xX])\][ \t]+)?(.+?)\s*$/.exec(lines[index]!)
      if (!item?.[2]?.trim()) continue
      const text = item[2].trim()
      const hash = contentHash(text.replace(/\s+/g, ' '))
      const count = (counts.get(hash) ?? 0) + 1
      counts.set(hash, count)
      items.push({ id: `${hash}-${count}`, text, aiChecked: item[1]?.toLowerCase() === 'x' })
    }
    if (items.length === before) continue
    title ||= name
    for (let index = heading.index; index < end; index++) removed.add(index)
  }

  return {
    title,
    items,
    bodyWithoutChecklist: items.length ? lines.filter((_, index) => !removed.has(index)).join(md.includes('\r\n') ? '\r\n' : '\n').trim() : md
  }
}
