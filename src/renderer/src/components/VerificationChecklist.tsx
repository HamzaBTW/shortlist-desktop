import { useTranslation } from 'react-i18next'
import type { ChecklistItem } from '../../../shared/checklist'
import { markdownInline } from './Markdown'

export function VerificationChecklist({ title, items, checked, onCheck }: {
  title: string
  items: ChecklistItem[]
  checked?: Record<string, boolean>
  onCheck: (id: string, value: boolean) => void
}) {
  const { t } = useTranslation()
  const isChecked = (item: ChecklistItem) => checked?.[item.id] ?? item.aiChecked
  return (
    <details className="sl-tile panel verification-checklist">
      <summary className="sl-t-title">
        {title}
        <span className="sl-badge sl-badge--muted">{t('job.checklistProgress', { checked: items.filter(isChecked).length, total: items.length })}</span>
      </summary>
      <ul className="plain">
        {items.map((item) => (
          <li key={item.id}>
            <label>
              <input type="checkbox" checked={isChecked(item)} onChange={(event) => onCheck(item.id, event.target.checked)} />
              <span>{markdownInline(item.text)}</span>
            </label>
          </li>
        ))}
      </ul>
    </details>
  )
}
