import assert from 'node:assert/strict'
import { createWriteStream, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { strFromU8, unzipSync } from 'fflate'
import { DEFAULT_EXPORT, writer } from '../shared/exportFormat'
import { XlsxFile } from './xlsx'

const dir = mkdtempSync(join(tmpdir(), 'xlsx-test-'))
try {
  const file = join(dir, 'out.xlsx')
  const disk = createWriteStream(file)
  await once(disk, 'ready')
  const out = new XlsxFile(disk, 'My <sheet>')
  const w = writer(['id', 'name'], { ...DEFAULT_EXPORT, format: 'excel' })
  out.write(w.header())
  // enough rows to pass several buffer sizes, so back-pressure is exercised
  for (let i = 0; i < 50_000; i++) if (!out.write(w.row([i, 'row ' + i]))) await once(out, 'drain')
  out.write(w.footer())
  await new Promise<void>((res, rej) => out.end((e?: Error | null) => (e ? rej(e) : res())))

  const zip = unzipSync(new Uint8Array(readFileSync(file)))
  assert.deepEqual(Object.keys(zip).sort(), [
    '[Content_Types].xml',
    '_rels/.rels',
    'xl/_rels/workbook.xml.rels',
    'xl/styles.xml',
    'xl/workbook.xml',
    'xl/worksheets/sheet1.xml'
  ])
  assert.match(strFromU8(zip['xl/workbook.xml']), /<sheet name="My &#60;sheet&#62;" sheetId="1" r:id="rId1"\/>/)
  const sheet = strFromU8(zip['xl/worksheets/sheet1.xml'])
  assert.ok(sheet.startsWith('<?xml'), 'the sheet starts with its XML declaration')
  assert.ok(sheet.endsWith('</sheetData></worksheet>\n'), 'the sheet is complete')
  assert.equal(sheet.match(/<row /g)!.length, 50_001, 'every row and the header made it in')
  assert.match(sheet, /<c r="B50001" t="inlineStr"><is><t xml:space="preserve">row 49999<\/t>/)
  console.log('xlsx: all tests passed')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
