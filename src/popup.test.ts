import { assert, test } from 'orca/testing'
import type { Card, Piece } from './view'
import { createPages } from './popup'

const piece = (key: string, source: string, more: Partial<Piece> = {}): Piece => ({ key, x: 0, y: 5, images: [{ source, width: 10, height: 4, alt: 'said' }], ...more })
const card = (id: Card['id'], ...pieces: Piece[]): Card => ({ id, name: id, height: 20, pieces })

test('sends a drawing once for as long as it shows, and nothing for a page that stays the same', () => {
  const pages = createPages()
  const button = { label: 'Open\tit\n', act: { do: 'work' as const } }
  const first = pages([card('live', piece('a', '<svg>\n\u0001</svg>')), card('agents', piece('b', '<b/>', { button }), piece('c', '<b/>'))])
  assert.deepEqual(first.lines, [
    'I\t1\t10\t4\t<svg> </svg>',
    'I\t2\t10\t4\t<b/>',
    'P\tlive:a\t0\t5\t-\tsaid\t1',
    'P\tagents:b\t0\t33\tb\tOpen it \t2',
    'P\tagents:c\t0\t33\t-\tsaid\t2',
    'E\t48',
  ])
  assert.deepEqual([...first.acts], [['agents:b', button.act]])
  assert.deepEqual(pages([card('live', piece('a', '<svg>\n\u0001</svg>')), card('agents', piece('b', '<b/>', { button }), piece('c', '<b/>'))]).lines, [])
  // Gone for one page, it has to be told anew: the window has dropped it.
  assert.deepEqual(pages([card('live', piece('a', '<b/>'))]).lines, ['P\tlive:a\t0\t5\t-\tsaid\t2', 'E\t20'])
  assert.equal(pages([card('live', piece('a', '<svg>\n\u0001</svg>'))]).lines[0], 'I\t3\t10\t4\t<svg> </svg>')
})
