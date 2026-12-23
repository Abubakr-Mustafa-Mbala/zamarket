import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { COMPANY, LEGAL_LINE } from '../src/lib/company.js'

test('the PACRA registration shows on the footer, receipts, agreements and PDFs', () => {
  assert.equal(COMPANY.legalName, 'ZaMarket Trading')
  assert.equal(COMPANY.regNo, '320261085418')
  assert.match(LEGAL_LINE, /ZaMarket Trading · Business Reg\. No\. 320261085418/)
  for (const f of ['src/pages/public/Marketplace.jsx', 'src/pages/admin/Receipt.jsx', 'src/pages/public/Agreement.jsx']) assert.match(fs.readFileSync(f, 'utf8'), /LEGAL_LINE/, f)
  assert.match(fs.readFileSync('src/lib/pdfDocs.js', 'utf8'), /LEGAL_LINE_PDF/)
})
