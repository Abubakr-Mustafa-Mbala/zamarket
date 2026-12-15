// Download a ZaMarket document (receipt, agreement, payout statement) as the
// same PDF that was emailed. The PDF code is loaded only when asked for.
import { supabase } from './supabase'

export async function downloadDoc(type, { id = null, ref = null, key = null } = {}) {
  const { data, error } = await supabase.rpc('document_data', { p_type: type, p_id: id, p_ref: ref == null ? null : String(ref), p_key: key })
  if (error) throw new Error(error.message)
  if (!data) throw new Error('That document could not be found.')
  const m = await import('./pdfDocs.js')
  m.downloadPdf(await m.buildDoc(type, data), m.docFilename(type, data))
}
