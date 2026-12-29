// 智能扩图 / 洗图的弹窗与结果对比。业务编排在 board.jsx，这里只做视图与本地合成。
// PhotoTools 自己持有 <dialog>，直接挂载即可，不能再包一层模态。
import { useEffect, useMemo, useRef, useState } from 'react'
import { PhotoTools } from './photo-tools.jsx'
import { finishPhoto, preparePhoto, suggestMask } from './photo-pixels.mjs'

export { PhotoTools, preparePhoto, suggestMask }

const maskBlob = async urlValue => {
  if (!urlValue) return null
  try {
    const response = await fetch(urlValue)
    if (!response.ok) return null
    return await response.blob()
  } catch {
    return null
  }
}

// 对比并保存：调用 finishPhoto 合成，滑杆对比原图，确认后返回 File 交给画布保存副本。
export function PhotoCompareDialog({ record, source, result, url, maskUrl, onSave, close }) {
  const ref = useRef(null)
  const [fileUrl, setFileUrl] = useState('')
  const [file, setFile] = useState(null)
  const [report, setReport] = useState('')
  const [error, setError] = useState('')
  const [warning, setWarning] = useState('')
  const [position, setPosition] = useState(50)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const opts = useMemo(() => ({
    mode: record?.mode === 'wash' ? 'wash' : 'expand',
    margins: record?.margins || {},
    lock: record?.lock || 'structure',
  }), [record])

  useEffect(() => {
    const dialog = ref.current
    if (dialog && !dialog.open) dialog.showModal()
    return () => { if (dialog?.open) dialog.close() }
  }, [])

  useEffect(() => {
    let alive = true
    let objectUrl = ''
    void (async () => {
      try {
        const mask = await maskBlob(maskUrl)
        if (alive && maskUrl && !mask) setWarning('保护蒙版加载失败，本次合成未包含保护区域。请重新打开对比或先检查素材。')
        const finished = await finishPhoto(url(source), url(result), { ...opts, mask })
        if (!alive) return
        objectUrl = URL.createObjectURL(finished.file)
        setFile(finished.file)
        setFileUrl(objectUrl)
        setReport(String(finished.report || ''))
      } catch (reason) {
        if (alive) setError(reason?.message || '本地合成失败，可先预览生成结果')
      }
    })()
    return () => { alive = false; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [source, result, url, maskUrl, opts])

  const save = async () => {
    if (!file || savingRef.current) return
    savingRef.current = true
    setSaving(true)
    setError('')
    try {
      await onSave(file)
      close()
    } catch (reason) {
      setError(reason?.message || '保存失败，请重试')
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return <dialog ref={ref} className="photo-compare-dialog" aria-label="对比并保存"
    style={{ padding: 0, border: 'none', borderRadius: 16, maxWidth: '92vw', background: '#fff' }}
    onCancel={event => { event.preventDefault(); close() }}>
    <div className="photo-compare-body" style={{ width: 'min(760px, 92vw)', maxHeight: '88vh', overflow: 'auto', padding: '18px 20px 20px' }}>
      <div className="studio-between" style={{ marginBottom: 12 }}>
        <strong>对比并保存 · {opts.mode === 'wash' ? '智能洗图' : '智能扩图'}</strong>
        <button type="button" onClick={close} aria-label="关闭对比">关闭</button>
      </div>
      {error && <p role="alert" style={{ color: '#b1633a', margin: '0 0 10px' }}>{error}</p>}
      {warning && <p role="status" style={{ color: '#b1633a', background: '#fdeee6', padding: '8px 10px', borderRadius: 10, margin: '0 0 10px' }}>{warning}</p>}
      <div style={{ position: 'relative', borderRadius: 12, overflow: 'hidden', border: '1px solid #eceaf5', background: '#f7f6ff', aspectRatio: '4 / 3' }}>
        <img src={url(source)} alt="原图" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain' }} />
        {fileUrl && <img src={fileUrl} alt="合成结果" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', clipPath: `inset(0 0 0 ${position}%)` }} />}
      </div>
      <label style={{ display: 'block', margin: '12px 0 6px', fontSize: 12, color: '#8b8b98' }}>
        拖动对比：左为原图，右为合成结果
        <input type="range" min="0" max="100" value={position} onChange={event => setPosition(Number(event.target.value))}
          style={{ display: 'block', width: '100%', marginTop: 6 }} />
      </label>
      <p style={{ margin: '8px 0', fontSize: 13, color: '#4b4b57' }}>
        {opts.mode === 'wash'
          ? (record?.localMaskId
            ? '洗图按手绘保护区域合成：保护内取自原图，其余按生成结果。'
            : '洗图未提供保护区域，整图以生成结果为准。')
          : '扩图会把原图按四边幅居中覆回，中心像素保持不变。'}
        {report ? ' ' + report : ''}
      </p>
      <div className="studio-row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
        <button type="button" onClick={close}>取消</button>
        <button type="button" className="primary" disabled={!file || saving} onClick={save}>
          {saving ? '保存中…' : '保存为新副本'}
        </button>
      </div>
      <p style={{ margin: '8px 0 0', fontSize: 12, color: '#8b8b98' }}>保存会新增一张合成副本，原图与生成结果都保留。</p>
    </div>
  </dialog>
}
