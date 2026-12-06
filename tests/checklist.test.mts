import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extractChecklist } from '../src/shared/checklist.ts'
import { newJob, restore } from '../src/renderer/src/jobs.ts'

test('extracts Markdown checklist items and preserves surrounding sections', () => {
  const result = extractChecklist([
    '# Summary', 'Drafts are ready.', '', '## **Verification Checklist** ##',
    '- [ ] Check contact details', '- [X] Review **dates**', '* Confirm availability', '1) Read the PDF',
    '', '## Next steps', 'Send it tomorrow.'
  ].join('\r\n'))
  assert.equal(result.title, 'Verification Checklist')
  assert.deepEqual(result.items.map(({ text, aiChecked }) => [text, aiChecked]), [
    ['Check contact details', false], ['Review **dates**', true], ['Confirm availability', false], ['Read the PDF', false]
  ])
  assert.equal(result.bodyWithoutChecklist, '# Summary\r\nDrafts are ready.\r\n\r\n## Next steps\r\nSend it tomorrow.')
})

test('standalone bold heading accepts duplicates and IDs survive reordering and checked-state changes', () => {
  const first = extractChecklist('**Pre-submission Checklist:**\n- [x] A\n- B\n- A\n\n**Next:**\nMore')
  const second = extractChecklist('###### Verification Checklist\n* B\n1. A\n2. A')
  assert.equal(first.title, 'Pre-submission Checklist')
  assert.equal(first.bodyWithoutChecklist, '**Next:**\nMore')
  assert.equal(new Set(first.items.map(({ id }) => id)).size, 3)
  assert.deepEqual(second.items.map(({ id }) => id), [first.items[1]!.id, first.items[0]!.id, first.items[2]!.id])
  const choice = { [first.items[0]!.id]: false }
  const job = { ...newJob('job', 'a posting', 'run'), phase: 'waiting', checklistChecked: choice }
  assert.deepEqual(restore(JSON.parse(JSON.stringify(job)), 'Stopped')?.checklistChecked, choice)
  assert.equal(restore({ id: 'legacy', input: 'a posting' }, 'Stopped')?.checklistChecked, undefined)
})

test('empty and fenced example sections stay in the update', () => {
  const md = '~~~md\n# Verification Checklist\n- Example\n~~~\n\n## Verification Checklist\nComing soon.\n\n## Other\n- Item'
  assert.deepEqual(extractChecklist(md), { title: '', items: [], bodyWithoutChecklist: md })
})
