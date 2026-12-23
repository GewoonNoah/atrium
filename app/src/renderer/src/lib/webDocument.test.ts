import { deflateRawSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { readDocument, unpack } from './webDocument'

vi.stubGlobal('document', { documentElement: { lang: 'nl' } })

/** A small zip, as office.test.ts makes it. */
function zip(files: Record<string, string>): Uint8Array<ArrayBuffer> {
  const parts: Buffer[] = []
  const index: Buffer[] = []
  let at = 0
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(text))
    const head = Buffer.alloc(30)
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
  end.writeUInt16LE(index.length / 2, 10)
  end.writeUInt32LE(at, 16)
  return new Uint8Array(Buffer.concat([...parts, ...index, end]))
}

describe('documents in the browser version', () => {
  it('shows a Word file', async () => {
    const data = zip({
      'word/document.xml':
        '<w:document><w:body><w:p><w:r><w:t>Plan één</w:t></w:r></w:p></w:body></w:document>',
    })
    const doc = await readDocument(new Blob([data]), 'a.docx')
    expect(doc).toMatchObject({ html: expect.stringContaining('<p>Plan één</p>') as string })
    expect('html' in doc && doc.html).toContain('<base target="_blank">')
  })
  it('only unpacks what a page is made of, up to a limit', async () => {
    const files = await unpack(zip({ 'xl/workbook.xml': 'book', 'xl/theme/theme1.xml': 'x' }))
    expect(new TextDecoder().decode(files('xl/workbook.xml')!)).toBe('book')
    expect(files('xl/theme/theme1.xml')).toBeNull()
    expect(files('xl/workbook.xml', 2)).toBeNull()
  })
  it('gives the PDF reader nothing but a PDF', async () => {
    const pdf = await readDocument(new Blob(['%PDF-1.7 …']), 'a.pdf')
    expect('pdf' in pdf && pdf.pdf.type).toBe('application/pdf')
    await expect(readDocument(new Blob(['<script>']), 'a.pdf')).rejects.toThrow()
  })
})
