import { Writable } from 'node:stream'
import { strToU8, Zip, ZipDeflate } from 'fflate'
import { sheetName } from '../shared/exportFormat'

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'

// cellXfs 0 = normal, 1 = bold (column names), 2 = date, 3 = date and time (the sheet writer picks these)
const STYLES =
  `${XML}<styleSheet xmlns="${NS}">` +
  '<numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts>' +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="4">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'

const parts = (name: string): [string, string][] => [
  [
    '[Content_Types].xml',
    `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'
  ],
  [
    '_rels/.rels',
    `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
  ],
  [
    'xl/workbook.xml',
    `${XML}<workbook xmlns="${NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`
  ],
  [
    'xl/_rels/workbook.xml.rels',
    `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'
  ],
  ['xl/styles.xml', STYLES]
]

/**
 * An .xlsx file written as a stream: the text written to this stream is the worksheet XML (see the 'excel'
 * writer in shared/exportFormat.ts), compressed into the zip on the fly and passed on to `file`. Memory stays
 * flat for any number of rows, and a slow disk pauses the query just as it does for the other formats.
 */
export class XlsxFile extends Writable {
  private file: Writable
  private zip: Zip
  private sheet: ZipDeflate
  private full = false

  constructor(file: Writable, name: string) {
    super()
    this.file = file
    this.zip = new Zip((err, chunk) => {
      if (err) this.destroy(err)
      else if (!this.file.write(chunk)) this.full = true
    })
    for (const [path, text] of parts(sheetName(name))) {
      const f = new ZipDeflate(path)
      this.zip.add(f)
      f.push(strToU8(text), true)
    }
    this.sheet = new ZipDeflate('xl/worksheets/sheet1.xml')
    this.zip.add(this.sheet)
    file.on('error', (e) => this.destroy(e))
  }

  _write(chunk: Buffer, _enc: BufferEncoding, cb: (e?: Error | null) => void): void {
    this.sheet.push(chunk)
    if (this.full) {
      this.full = false
      this.file.once('drain', () => cb())
    } else cb()
  }

  _final(cb: (e?: Error | null) => void): void {
    this.sheet.push(new Uint8Array(0), true)
    this.zip.end()
    this.file.end((e?: Error | null) => cb(e))
  }

  _destroy(err: Error | null, cb: (e?: Error | null) => void): void {
    this.file.destroy()
    cb(err)
  }
}
