import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MAX_SLOT, SOURCES, type Slots, type Source } from '../../../shared/slots'

function SlotField({ source, value, onCommit }: { source: Source; value: number; onCommit: (n: number) => void }) {
  const { t } = useTranslation()
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const valid = /^\d{1,3}$/.test(text) && Number(text) <= MAX_SLOT
  return (
    <label className="slot-field">
      <span className="sl-t-label">{t(`source.${source}`)}</span>
      <input
        type="number"
        inputMode="numeric"
        className="field"
        min={0}
        max={MAX_SLOT}
        step={1}
        value={text}
        aria-invalid={!valid}
        onChange={(e) => {
          setText(e.target.value)
          if (/^\d{1,3}$/.test(e.target.value) && Number(e.target.value) <= MAX_SLOT) onCommit(Number(e.target.value))
        }}
        onBlur={() => !valid && setText(String(value))}
      />
      {!valid && (
        <span className="sl-t-sm" role="alert">
          {t('settings.slotsInvalid')}
        </span>
      )}
    </label>
  )
}

/** The four job-source numbers; used in Settings and on Search & rank, both saving the same setting. */
export function SlotFields({ slots, onChange }: { slots: Slots; onChange: (slots: Slots) => void }) {
  return (
    <div className="slot-grid">
      {SOURCES.map((source) => (
        <SlotField key={source} source={source} value={slots[source]} onCommit={(n) => onChange({ ...slots, [source]: n })} />
      ))}
    </div>
  )
}
