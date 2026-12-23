// ZaMarket's legal details, as on the PACRA certificate (23 Dec 2026).
// One place, so the footer, receipts, agreements and PDFs always agree.
export const COMPANY = {
  brand: 'ZaMarket',
  legalName: 'ZaMarket Trading',
  regNo: '320261085418',
  regBody: 'PACRA',
}
// "ZaMarket Trading · Business Reg. No. 320261085418"
export const LEGAL_LINE = `${COMPANY.legalName} · Business Reg. No. ${COMPANY.regNo}`
// The same, with plain hyphens, for PDFs drawn with the standard fonts.
export const LEGAL_LINE_PDF = `${COMPANY.legalName}  -  Business Reg. No. ${COMPANY.regNo}`
