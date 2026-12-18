// Download a ZaMarket document (receipt, agreement, payout statement) as the
// same PDF that was emailed. The PDF code is loaded only when asked for.
import { supabase } from './supabase'

// The Marketing Manager's signed agreement and pay statements live in their own tables.
export const MANAGER_DOCS = ['employment', 'mpay']

export async function downloadDoc(type, { id = null, ref = null, key = null } = {}) {
  const { data, error } = MANAGER_DOCS.includes(type)
    ? await supabase.rpc('manager_doc_data', { p_type: type, p_id: id })
    : await supabase.rpc('document_data', { p_type: type, p_id: id, p_ref: ref == null ? null : String(ref), p_key: key })
  if (error) throw new Error(error.message)
  if (!data) throw new Error('That document could not be found.')
  const m = await import('./pdfDocs.js')
  m.downloadPdf(await m.buildDoc(type, data), m.docFilename(type, data))
}
