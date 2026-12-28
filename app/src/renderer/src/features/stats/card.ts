import type { YearStats, YearStory } from '@/api/types'
import { displayName } from '@/lib/files'
import { t } from '@/lib/i18n'
import { num, topIndex } from '@/lib/stats'
import { calendarOf, clock, hoursOf, shade, titleName, titleText } from '@/lib/story'

/**
 * The picture that people share. It has no names, words or messages of anybody: only numbers and
 * emoji. The names of the top three only come along when you ask for them.
 */
export const CARD = { width: 1080, height: 1350 }

const PAD = 56
const GAP = 20
const COLORS = {
  page: '#0f1115',
  ink: '#ffffff',
  soft: 'rgba(255, 255, 255, 0.72)',
  teal: '#0f6b60',
  sun: '#ffc94d',
  plum: '#3d1766',
  coral: '#b3301a',
  sand: '#f4ead9',
  dark: '#1d1a14',
  darkSoft: 'rgba(29, 26, 20, 0.72)',
}
const SHADES = ['rgba(255,255,255,0.12)', '#2f9082', '#6bc0a9', '#ffe19a', '#ffc94d']

interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** Draws the card and answers a PNG. */
export async function drawCard(
  stats: YearStats,
  story: YearStory | null,
  names: boolean,
): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = CARD.width
  canvas.height = CARD.height
  const c = canvas.getContext('2d')
  if (!c) throw new Error('no canvas')
  const family = getComputedStyle(document.body).fontFamily
  await document.fonts.ready
  const { all } = stats

  const font = (size: number, weight = 700): void => {
    c.font = `${weight} ${size}px ${family}`
  }
  /** Writes one line, smaller when it does not fit. A name can still be too long, so it ends in dots. */
  const write = (
    text: string,
    x: number,
    y: number,
    size: number,
    color: string,
    { weight = 700, width = CARD.width, align = 'left' as CanvasTextAlign } = {},
  ): void => {
    let at = size
    font(at, weight)
    while (at > size * 0.55 && c.measureText(text).width > width) {
      at -= 2
      font(at, weight)
    }
    let shown = text
    const letters = Array.from(text)
    while (c.measureText(shown).width > width && letters.length > 1) {
      letters.pop()
      shown = `${letters.join('').trimEnd()}…`
    }
    c.fillStyle = color
    c.textAlign = align
    c.fillText(shown, x, y)
  }
  const tile = ({ x, y, w, h }: Box, color: string, radius = 28): void => {
    c.fillStyle = color
    c.beginPath()
    c.roundRect(x, y, w, h, radius)
    c.fill()
  }
  const stat = (box: Box, color: string, value: string, label: string, dark = false): void => {
    tile(box, color)
    const width = box.w - 64
    write(value, box.x + 32, box.y + box.h / 2 + 22, 84, dark ? COLORS.dark : COLORS.ink, { width })
    write(label, box.x + 32, box.y + box.h - 34, 28, dark ? COLORS.darkSoft : COLORS.soft, {
      weight: 500,
      width,
    })
  }

  c.fillStyle = COLORS.page
  c.fillRect(0, 0, CARD.width, CARD.height)
  const inner = CARD.width - PAD * 2
  write('Atrium Wrapped', PAD, 98, 40, COLORS.ink)
  write(
    stats.year === 0 ? t('Everything') : String(stats.year),
    CARD.width - PAD,
    98,
    40,
    COLORS.soft,
    {
      align: 'right',
    },
  )

  // The year: how many, and a square for each day.
  const top: Box = { x: PAD, y: 136, w: inner, h: 440 }
  tile(top, COLORS.teal)
  write(num(all.total), top.x + 36, top.y + 142, 132, COLORS.ink, { width: inner - 72 })
  write(
    t('messages with {0} people', num(stats.people_count)),
    top.x + 36,
    top.y + 194,
    34,
    COLORS.soft,
    { weight: 500, width: inner - 72 },
  )
  if (story && stats.year > 0) {
    const { weeks, most } = calendarOf(stats.year, story.days)
    const step = (inner - 72) / weeks.length
    weeks.forEach((week, i) =>
      week.forEach((day, j) => {
        if (!day) return
        c.fillStyle = SHADES[shade(day.count, most)]!
        c.beginPath()
        c.roundRect(top.x + 36 + i * step, top.y + 240 + j * 24, step - 4, 20, 4)
        c.fill()
      }),
    )
  } else {
    const most = Math.max(1, ...all.months.map((m) => m.total))
    const step = (inner - 72) / all.months.length
    all.months.forEach((m, i) => {
      const height = Math.max(4, (m.total / most) * 164)
      c.fillStyle = SHADES[4]!
      c.fillRect(top.x + 36 + i * step, top.y + 404 - height, Math.max(1, step - 4), height)
    })
  }

  const half = (inner - GAP) / 2
  let y = top.y + top.h + GAP
  // The title and the hours of the day.
  const title: Box = { x: PAD, y, w: half, h: 210 }
  if (story && story.habits.length > 0) {
    tile(title, COLORS.plum)
    write(t('My title'), title.x + 32, title.y + 58, 28, COLORS.soft, { weight: 500 })
    write(titleText(titleName(story.habits)), title.x + 32, title.y + 134, 60, COLORS.ink, {
      width: half - 64,
    })
  } else {
    stat(title, COLORS.plum, num(all.mine), t('sent by me'))
  }
  const hours = story ? hoursOf(story.week) : all.hours
  const peak = topIndex(hours)
  const day: Box = { x: PAD + half + GAP, y, w: half, h: 210 }
  tile(day, COLORS.sun)
  write(clock(Math.max(0, peak)), day.x + 32, day.y + 82, 60, COLORS.dark, { width: half - 64 })
  write(t('is my hour'), day.x + half - 32, day.y + 78, 28, COLORS.darkSoft, {
    weight: 500,
    align: 'right',
    width: half / 2 - 40,
  })
  const most = Math.max(1, ...hours)
  const step = (half - 64) / 24
  hours.forEach((n, hour) => {
    const height = Math.max(3, (n / most) * 78)
    c.fillStyle = hour === peak ? COLORS.coral : COLORS.dark
    c.fillRect(day.x + 32 + hour * step, day.y + 184 - height, step - 4, height)
  })

  y += 210 + GAP
  stat({ x: PAD, y, w: half, h: 190 }, COLORS.sand, num(all.my_words), t('words by me'), true)
  const talk = story?.long_talk
  const second: Box = { x: PAD + half + GAP, y, w: half, h: 190 }
  if (talk) stat(second, COLORS.coral, num(talk.count), t('messages without a break'))
  else stat(second, COLORS.coral, num(stats.group_count), t('groups'))

  y += 190 + GAP
  const last: Box = { x: PAD, y, w: inner, h: CARD.height - PAD - y }
  tile(last, '#22262f')
  const people = names ? stats.people.slice(0, 3) : []
  const emojis = all.my_emojis.slice(0, 5)
  if (people.length > 0) {
    const width = (inner - 64) / people.length
    people.forEach((p, i) => {
      const x = last.x + 32 + i * width
      write(`${i + 1}. ${displayName(p.title)}`, x, last.y + last.h / 2 + 2, 40, COLORS.ink, {
        width: width - 24,
      })
      write(num(p.total), x, last.y + last.h / 2 + 46, 28, COLORS.soft, { weight: 500 })
    })
  } else if (emojis.length > 0) {
    const width = (inner - 64) / emojis.length
    emojis.forEach((e, i) =>
      write(e.name, last.x + 32 + (i + 0.5) * width, last.y + last.h / 2 + 30, 84, COLORS.ink, {
        align: 'center',
        weight: 400,
      }),
    )
  } else {
    write(
      t('{0} days with messages', num(story?.days.length ?? 0)),
      last.x + 32,
      last.y + last.h / 2 + 16,
      48,
      COLORS.ink,
    )
  }
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('no picture'))), 'image/png'),
  )
}
