// =============================================================================
// VELO Frontend -- Markdown to DOM nodes (FE-194)
// =============================================================================

import { describe, expect, it, vi } from 'vitest'
import { h } from 'vue'
import { mount } from '@vue/test-utils'
import { renderMarkdown, type MarkdownOptions } from '@/utils/markdown'

const openLink = vi.fn<MarkdownOptions['openLink']>()

function draw(source: string, title = '') {
  return mount(() => h('div', renderMarkdown(source, { openLink, title })))
}

/** The markup inside the root, without the attributes of the links. */
function html(source: string, title = ''): string {
  return (draw(source, title).element as HTMLElement).innerHTML
}

describe('renderMarkdown', () => {
  it.each([
    ['a paragraph over two lines', 'One\ntwo\n\nThree', '<p>One two</p><p>Three</p>'],
    ['headings, the page keeps the h1', '# A\n## B\n### C ##', '<h2>A</h2><h2>B</h2><h3>C</h3>'],
    [
      'emphasis',
      '**b** *i* ***x*** __u__',
      '<p><strong>b</strong> <em>i</em> <strong><em>x</em></strong> <strong>u</strong></p>',
    ],
    ['a hard break', 'a  \nb\\\nc', '<p>a<br>b<br>c</p>'],
    ['a rule', 'a\n\n---\n\nb', '<p>a</p><hr><p>b</p>'],
    ['a quote', '> a\n> b', '<blockquote><p>a b</p></blockquote>'],
    ['a bullet list', '- a\n- b', '<ul><li>a</li><li>b</li></ul>'],
    ['escaped marks', '\\*a\\* 5 \\# 6', '<p>*a* 5 # 6</p>'],
    ['stars that are not emphasis', '2 * 3 * 4, a_b_c', '<p>2 * 3 * 4, a_b_c</p>'],
    ['Windows line ends', '# a\r\n\r\nb', '<h2>a</h2><p>b</p>'],
  ])('%s', (_, source, expected) => {
    expect(html(source)).toBe(expected)
  })

  it('an ordered item keeps the number it was written with', () => {
    expect(html('7. a\n\n9. b')).toBe('<ol><li value="7">a</li><li value="9">b</li></ol>')
  })

  it('a wrapped sentence that begins with a number stays in its paragraph', () => {
    expect(html('no later than day\n14. of the month')).toBe(
      '<p>no later than day 14. of the month</p>',
    )
    expect(html('The person:\n1. pays')).toBe('<p>The person:</p><ol><li value="1">pays</li></ol>')
  })

  it('a list inside an item, and a second paragraph of an item', () => {
    expect(html('1. a\n   - b\n   - c\n2. d\n\n   e')).toBe(
      '<ol><li value="1">a<ul><li>b</li><li>c</li></ul></li>' +
        '<li value="2"><p>d</p><p>e</p></li></ol>',
    )
  })

  it('leaves out a first heading that repeats the title, and only that one', () => {
    expect(html('# Terms\n\nText\n\n# Terms', 'Terms')).toBe('<p>Text</p><h2>Terms</h2>')
    expect(html('## Terms\n\nText', 'Terms')).toBe('<h2>Terms</h2><p>Text</p>')
    expect(html('# Rules\n\nText', 'Terms')).toBe('<h2>Rules</h2><p>Text</p>')
  })

  it('HTML and what it does not know come out as words', () => {
    expect(html('<img src=x onerror=alert(1)>')).toBe('<p>&lt;img src=x onerror=alert(1)&gt;</p>')
    expect(html('| a | b |')).toBe('<p>| a | b |</p>')
  })

  it('a web link opens through the host', async () => {
    const link = draw('See [the **site**](https://a.test/x_(y)).').get('a')
    expect(link.html()).toContain('the <strong>site</strong>')

    const click = new MouseEvent('click', { cancelable: true })
    link.element.dispatchEvent(click)
    expect(openLink).toHaveBeenCalledWith('https://a.test/x_(y)')
    expect(click.defaultPrevented).toBe(true)
  })

  it('a mail link is the browser’s; any other address keeps only its words', () => {
    expect(draw('[mail](mailto:a@b.test)').get('a').attributes('href')).toBe('mailto:a@b.test')
    for (const url of ['javascript:alert(1)', 'http://a.test', '/admin', 'data:text/html,x']) {
      expect(html(`[words](${url})`)).toBe('<p><span>words</span></p>')
    }
  })
})
