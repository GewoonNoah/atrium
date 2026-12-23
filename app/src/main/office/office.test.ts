import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { calendarFile } from '../../shared/ics'
import { documentPage, kindOf } from '../../shared/office/page'
import { parseCsv } from '../../shared/office/sheet'
import { readZip } from '../util/zip'

/** A small zip, made here so no sample files are needed. */
function zip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = []
  const index: Buffer[] = []
  let at = 0
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(text))
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0)
    head.writeUInt16LE(8, 8)
    head.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(8, 10)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(at, 42)
    index.push(entry, Buffer.from(name))
    parts.push(head, Buffer.from(name), data)
    at += 30 + name.length + data.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, ...index, end])
}
const body = (page: string): string => /<body>(.*)<\/body>/s.exec(page)![1]!

describe('Word', () => {
  const word = (xml: string, more: Record<string, string> = {}): string =>
    body(
      documentPage(
        'word',
        zip({ 'word/document.xml': `<w:document><w:body>${xml}</w:body></w:document>`, ...more }),
        'a',
        'nl',
        readZip,
      ),
    )
  it('shows headings, formatting, lists and tables', () => {
    const html = word(
      '<w:p><w:pPr><w:pStyle w:val="Kop1"/></w:pPr><w:r><w:t>Plan</w:t></w:r></w:p>' +
        '<w:p><w:r><w:rPr><w:b/><w:i w:val="0"/></w:rPr><w:t>dik &amp; vet</w:t></w:r></w:p>' +
        '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>een</w:t></w:r></w:p>' +
        '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>twee</w:t></w:r></w:p>' +
        '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>cel</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
      {
        'word/styles.xml':
          '<w:styles><w:style w:styleId="Kop1"><w:name w:val="heading 1"/></w:style></w:styles>',
        'word/numbering.xml':
          '<w:numbering><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
      },
    )
    expect(html).toContain('<h1>Plan</h1>')
    expect(html).toContain('<b>dik &#38; vet</b>')
    expect(html).not.toContain('<i>')
    expect(html).toMatch(/<span>1\.<\/span><span>een.*<span>2\.<\/span><span>twee/)
    expect(html).toContain('<td><p>cel</p></td>')
  })
  it('lets nothing in that runs', () => {
    const html = word(
      '<w:p><w:r><w:t>&lt;script&gt;alert(1)&lt;/script&gt;</w:t></w:r><w:hyperlink r:id="r1"><w:r><w:t>klik</w:t></w:r></w:hyperlink></w:p>',
      {
        'word/_rels/document.xml.rels':
          '<Relationships><Relationship Id="r1" Target="javascript:alert(1)"/></Relationships>',
      },
    )
    expect(html).not.toMatch(/<script|javascript:/)
    expect(html).toContain('klik')
  })
})

describe('Excel and csv', () => {
  it('shows what the cells show', () => {
    const page = documentPage(
      'sheet',
      zip({
        'xl/workbook.xml': '<workbook><sheets><sheet name="Uren" r:id="r1"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels':
          '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
        'xl/sharedStrings.xml': '<sst><si><t>Sanne</t></si></sst>',
        'xl/styles.xml':
          '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="9"/></cellXfs></styleSheet>',
        'xl/worksheets/sheet1.xml':
          '<worksheet><sheetData><row r="2"><c r="A2" t="s"><v>0</v></c><c r="C2" s="1"><v>46014</v></c><c r="D2" s="2"><v>0.25</v></c><c r="E2"><v>1.5</v></c></row></sheetData></worksheet>',
      }),
      'a',
      'nl',
      readZip,
    )
    expect(body(page)).toMatch(/<th>2<\/th><td>Sanne<\/td><td><\/td><td>23 dec 2025<\/td>/)
    expect(body(page)).toMatch(/25\s?%/)
    expect(body(page)).toContain('1,5')
  })
  it('reads csv with quotes and any separator', () => {
    expect(parseCsv('a;b\r\n"x;""y""\nz";2').rows).toEqual([
      ['a', 'b'],
      ['x;"y"\nz', '2'],
    ])
  })
  it('knows files by their name', () => {
    expect([kindOf('Plan.DOCX'), kindOf('a.xlsx'), kindOf('a.exe'), kindOf('docx')]).toEqual([
      'word',
      'sheet',
      null,
      null,
    ])
  })
})

it('makes an appointment', () => {
  const file = calendarFile(
    { title: 'Bellen, met Sanne', notes: 'a\nb', start: Date.UTC(2026, 11, 23, 14) },
    'x',
    0,
  )
  expect(file).toContain('DTSTART:20261223T140000Z\r\nDTEND:20261223T150000Z')
  expect(file).toContain('SUMMARY:Bellen\\, met Sanne')
  expect(file).toContain('DESCRIPTION:a\\nb')
})
