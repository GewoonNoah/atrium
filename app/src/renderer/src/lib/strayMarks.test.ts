import { describe, expect, it } from 'vitest'
import { strayMarks } from './strayMarks'

describe('strayMarks', () => {
  it('cleans the fields of a bot', () => {
    expect(
      strayMarks(
        '<table><tr><td><strong>*Status*</strong><br>Queued</td><td><strong>*Commit*</strong><br><a href="https://example.com/c">`33ebf1e (feat/5121-drive)`</a></td></tr></table>',
      ),
    ).toBe(
      '<table><tr><td><strong>Status</strong><br>Queued</td><td><strong>Commit</strong><br><a href="https://example.com/c"><code>33ebf1e (feat/5121-drive)</code></a></td></tr></table>',
    )
  })

  it('takes away a star that ended up after the bold', () => {
    expect(strayMarks('<strong>*It&#39;s done.</strong>* Next')).toBe(
      '<strong>It&#39;s done.</strong> Next',
    )
  })

  it('leaves other signs alone', () => {
    for (const html of [
      '<strong>Status</strong>',
      '<strong>2*3*4</strong>',
      '<strong>*required</strong> field',
      '<strong>* a *</strong>',
      '*Status* and `code`',
      '<a href="https://example.com">see `a` and `b`</a>',
      '<code>&lt;b&gt;*x*&lt;/b&gt;</code>',
    ])
      expect(strayMarks(html)).toBe(html)
  })
})
