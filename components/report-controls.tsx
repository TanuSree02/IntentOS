'use client'

import { useState } from 'react'
import { Download, Eye } from 'lucide-react'
import { recordService, type Report } from '@/lib/services'
import { Dialog, message, Notice, readable } from './shared'

export function ReportControls({ report }: { report: Report }) {
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof recordService.reportPreview>>>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function action(format?: Report['format']) {
    setBusy(true)
    setError('')
    try {
      if (!format) {
        setPreview(await recordService.reportPreview(report.id))
        return
      }
      const blob = await recordService.exportReport(report.id, format)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `report-${report.id}.${format}`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (failure) { setError(message(failure)) }
    finally { setBusy(false) }
  }
  return <><div className="button-row"><button className="button-outline" disabled={busy || report.status !== 'ready'} onClick={() => void action()}><Eye size={14} /> Preview</button>
    {(['pdf', 'csv'] as const).map((format) => <button key={format} className="button-outline" disabled={busy || report.status !== 'ready'} onClick={() => void action(format)}><Download size={14} /> {format.toUpperCase()}</button>)}</div>
    <Notice error={error} />
    {preview && <Dialog title={preview.title} onClose={() => setPreview(undefined)} wide><p>{preview.summary}</p>
      {preview.rows.map((row, index) => <dl className="detail-list" key={index}>{Object.entries(row).map(([key, value]) => <div key={key}><dt>{readable(key)}</dt><dd>{value}</dd></div>)}</dl>)}
    </Dialog>}
  </>
}
