// The hands-free page: it listens, sends what was said to Atrium and says the answer. Everything
// clever happens in Atrium itself (core/internal/handsfree).

const T = {
  nl: {
    setup: 'Siri en Android', send: 'Stuur', wake: 'Luister steeds naar “Atrium”', pocket: 'Zwart scherm', close: 'Sluiten',
    pocketOff: 'Houd het scherm twee seconden vast om terug te gaan',
    off: 'Tik om te beginnen', ready: 'Ik let op nieuws', readyWake: 'Zeg “Atrium”', listening: 'Ik luister', thinking: 'Even kijken', speaking: 'Tik om te praten',
    online: 'Verbonden met je computer', offline: 'Geen verbinding met je computer', key: 'Open deze pagina met de link uit Atrium',
    deaf: 'Deze browser kan niet luisteren. Typen kan wel. Gebruik Chrome op Android, of Safari op een iPhone.', mic: 'De microfoon mag niet. Sta hem toe bij de instellingen van deze pagina.',
    lost: 'Ik heb geen verbinding met je computer. Als je net ja zei, controleer dan of het bericht verstuurd is.', type: 'Of typ wat je wilt',
    chips: ['Wat heb ik gemist?', 'Hoe staat het met T3 Code?', 'Start een agent', 'Help'],
    agent: 'Start een agent', news: 'Wat heb ik gemist?',
    siriTitle: 'Siri: AirPods, Apple Watch, iPhone, HomePod', siriIntro: 'Maak op je iPhone één keer een opdracht in de app Opdrachten. Daarna zeg je op elk apparaat: Hé Siri, Atrium.',
    steps: [
      ['Maak een nieuwe opdracht en noem hem Atrium. Zet bij de details Toon op Apple Watch aan.'],
      ['Voeg Tekst toe, met deze tekst. Voeg daarna Stel variabele in toe, met de naam Gezegd.', 'Wat heb ik gemist?'],
      ['Voeg Herhaal toe, 25 keer. De volgende stappen komen daarbinnen.'],
      ['Voeg Haal inhoud van URL op toe, met dit adres. Kies als methode POST.', '@url'],
      ['Voeg een kop toe met de naam Authorization en deze waarde. Dit is je sleutel: deel hem met niemand.', '@key'],
      ['Kies als inhoud JSON, met twee tekstvelden: text met de variabele Gezegd, en client met de waarde siri.'],
      ['Voeg Haal woordenboekwaarde op toe, voor de sleutel say. Zet hem in de variabele Antwoord.'],
      ['Voeg Haal woordenboekwaarde op toe, voor de sleutel next, uit de inhoud van de URL.'],
      ['Voeg Als toe: is die waarde end, dan Spreek tekst uit met Antwoord, en daarna Stop opdracht.'],
      ['Voeg na Einde als toe: Vraag om invoer, type Tekst, met Antwoord als vraag. Zet het resultaat in de variabele Gezegd.'],
    ],
    siriAgent: 'Maak een kopie met de naam T3 Code en als eerste tekst “Start een agent”. Dan is Hé Siri, T3 Code genoeg om een agent te starten. Op een Apple Watch Ultra kun je hem aan de actieknop geven.',
    autoTitle: 'Vanzelf beginnen bij een nieuw bericht', autoIntro: 'Je telefoon begint dan zelf: je hoort wie er iets stuurt en kunt meteen antwoorden. Heb je het al gelezen of gehoord, dan blijft hij stil. Laat Nieuwe berichten voorlezen aan staan in Atrium.',
    tapNews: 'Er is nieuws. Tik om het te horen.',
    autoIphoneTitle: 'iPhone, met iOS 27 of nieuwer',
    autoIphone: [
      ['Maak eerst de opdracht Atrium hierboven. Maak daar een kopie van en noem die Atrium bericht.'],
      ['Verander de eerste tekst in deze.', '@new'],
      ['Verander de waarde van client in deze.', 'auto'],
      ['Vervang Vraag om invoer door Spreek tekst uit met Antwoord, en daarna Dicteer tekst. Zet het gedicteerde in de variabele Gezegd.'],
      ['Voeg een automatisering toe die begint bij een melding van WhatsApp, of van een andere app. Laat hem beginnen zonder te vragen, als je iPhone die keuze geeft.'],
      ['Zet bij Privacy aan dat de opdracht mag werken als je iPhone vergrendeld is.'],
    ],
    autoAndroidTitle: 'Android',
    autoAndroid: [
      ['Zet deze pagina op je startscherm, open hem daar, tik één keer op de bol en sta de microfoon toe.'],
      ['Installeer MacroDroid en maak een macro. Kies als trigger een ontvangen melding, van WhatsApp of van een andere app.'],
      ['Kies als actie een website openen, met dit adres.', '@start'],
      ['Kies als voorwaarde dat je oortjes verbonden zijn. Dan begint je telefoon niet hardop te praten in een kamer.'],
      ['Sta MacroDroid toe om over andere apps heen te openen. Met een vergrendeld scherm begint Atrium niet.'],
    ],
    androidTitle: 'Android', androidIntro: 'Kies in het menu van Chrome Toevoegen aan startscherm. Open Atrium voor je vertrekt en tik één keer op de bol. Laat het scherm aan en kies Zwart scherm als de telefoon in je zak gaat. De knop van je oortjes laat Atrium luisteren, als je telefoon dat doorgeeft.',
    forgetTitle: 'Deze telefoon loskoppelen', forgetIntro: 'De sleutel gaat van dit apparaat. Telefoon kwijt? Maak dan in Atrium een nieuwe sleutel.', forget: 'Loskoppelen', copy: 'Kopieer', copied: 'Gekopieerd',
  },
  en: {
    setup: 'Siri and Android', send: 'Send', wake: 'Keep listening for “Atrium”', pocket: 'Black screen', close: 'Close',
    pocketOff: 'Hold the screen for two seconds to go back',
    off: 'Tap to start', ready: 'Waiting for news', readyWake: 'Say “Atrium”', listening: 'Listening', thinking: 'One moment', speaking: 'Tap to talk',
    online: 'Connected to your computer', offline: 'No connection to your computer', key: 'Open this page with the link from Atrium',
    deaf: 'This browser cannot listen, but you can type. Use Chrome on Android, or Safari on an iPhone.', mic: 'The microphone is not allowed. Allow it in the settings of this page.',
    lost: 'I have no connection to your computer. If you just said yes, check whether the message was sent.', type: 'Or type what you want',
    chips: ['What did I miss?', 'How is T3 Code doing?', 'Start an agent', 'Help'],
    agent: 'Start an agent', news: 'What did I miss?',
    siriTitle: 'Siri: AirPods, Apple Watch, iPhone, HomePod', siriIntro: 'Make a shortcut once, in the Shortcuts app on your iPhone. After that, say on any device: Hey Siri, Atrium.',
    steps: [
      ['Make a new shortcut and call it Atrium. In its details, turn on Show on Apple Watch.'],
      ['Add Text, with this text. Then add Set Variable, with the name Said.', 'What did I miss?'],
      ['Add Repeat, 25 times. The next steps go inside it.'],
      ['Add Get Contents of URL, with this address. Choose POST as the method.', '@url'],
      ['Add a header with the name Authorization and this value. This is your key: share it with nobody.', '@key'],
      ['Choose JSON as the body, with two text fields: text with the variable Said, and client with the value siri.'],
      ['Add Get Dictionary Value, for the key say. Put it in the variable Answer.'],
      ['Add Get Dictionary Value, for the key next, from the contents of the URL.'],
      ['Add If: when that value is end, Speak Text with Answer, and then Stop This Shortcut.'],
      ['After End If, add Ask for Input, type Text, with Answer as the prompt. Put the result in the variable Said.'],
    ],
    siriAgent: 'Make a copy with the name T3 Code and “Start an agent” as the first text. Then Hey Siri, T3 Code is enough to start one. On an Apple Watch Ultra you can give it to the Action button.',
    autoTitle: 'Start by itself when a message comes in', autoIntro: 'Your phone then starts by itself: you hear who wrote and can answer at once. It stays silent about what you read or heard already. Keep Say new messages out loud on in Atrium.',
    tapNews: 'There is news. Tap to hear it.',
    autoIphoneTitle: 'iPhone, with iOS 27 or newer',
    autoIphone: [
      ['First make the shortcut Atrium above. Make a copy of it and call that Atrium message.'],
      ['Change the first text to this one.', '@new'],
      ['Change the value of client to this one.', 'auto'],
      ['Replace Ask for Input by Speak Text with Answer, and after it Dictate Text. Put what was dictated in the variable Said.'],
      ['Add an automation that starts at a notification from WhatsApp, or from another app. Let it run without asking, if your iPhone offers that.'],
      ['Under Privacy, allow the shortcut to run while your iPhone is locked.'],
    ],
    autoAndroidTitle: 'Android',
    autoAndroid: [
      ['Put this page on your home screen, open it there, tap the orb once and allow the microphone.'],
      ['Install MacroDroid and make a macro. As the trigger, choose a received notification, from WhatsApp or from another app.'],
      ['As the action, choose to open a website, with this address.', '@start'],
      ['As the constraint, choose that your earbuds are connected. Then your phone does not start talking out loud in a room.'],
      ['Allow MacroDroid to open over other apps. Atrium does not start while the screen is locked.'],
    ],
    androidTitle: 'Android', androidIntro: 'Choose Add to Home screen in the menu of Chrome. Open Atrium before you leave and tap the orb once. Keep the screen on, and choose Black screen when the phone goes in your pocket. The button on your earbuds makes Atrium listen, if your phone passes it on.',
    forgetTitle: 'Disconnect this phone', forgetIntro: 'The key leaves this device. Lost a phone? Make a new key in Atrium.', forget: 'Disconnect', copy: 'Copy', copied: 'Copied',
  },
}

const $ = (id) => document.getElementById(id)
const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition
const WAKE = /^\W*(?:(?:hé|hee|hey|he|hi|hoi|ok|oké|oke|okay)\W+)?(?:a ?trium|att?rium|atrion|att?riom|att?reum|atriu|adrium|adrion|etrium|atrim|hatrium)\b/i
// Nothing comes after these, so there is no need to wait until the browser is sure.
const QUICK = /^(?:ja|jawel|ja hoor|ja graag|ja doe maar|doe maar|prima|oké|oke|ok|verstuur|stop|klaar|volgende|herhaal|herhaal dat|nog een keer|laat maar|help|yes|yep|yeah|yes please|okay|go ahead|send it|done|next|repeat|repeat that|again|never mind|cancel)[.!]?$/i
const QUICK_MS = 550

let lang = navigator.language?.startsWith('nl') ? 'nl' : 'en'
let state = 'off'
let heardId = 0 // the last announcement that was said out loud
let after = 0
let run = 0 // goes up when something else starts, so what was going on knows to stop
let waiting = [] // announcements that wait for the end of a conversation
let recognizer = null
let silent = null
let lock = null
let polling = false
let auto = false // a notification started this, so the screen may go off after it
let firstTap = '' // what the first tap asks

const NEW = '@new' // asks for what just came in, see start.go

const t = (k) => T[lang][k]

// The key comes in the part of the address that a browser never sends anywhere.
const given = new URLSearchParams(location.hash.slice(1)).get('k')
if (given) localStorage.setItem('key', given)
if (given || location.hash) history.replaceState(null, '', location.pathname + location.search)
const key = () => localStorage.getItem('key') ?? ''

// --- talking to Atrium ---------------------------------------------------------

async function api(path, body, signal) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${key()}`, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body), signal, cache: 'no-store',
  })
  const out = await res.json()
  link(res.status !== 401, res.status === 401 ? t('key') : t('online'))
  if (!res.ok) throw Object.assign(new Error(out.error ?? res.statusText), { status: res.status })
  return out
}

function link(ok, text) {
  $('link').dataset.ok = ok ? 'yes' : 'no'
  $('link').textContent = text
}

async function poll() {
  if (polling || !key()) return
  polling = true
  let wait = 2000
  for (;;) {
    try {
      const out = await api(`api/news?after=${after}`, null, AbortSignal.timeout(40_000))
      if (out.lang !== lang && T[out.lang]) setLang(out.lang)
      after = out.last
      wait = 2000
      if (out.news.length) {
        waiting = [...waiting, ...out.news].slice(-5)
        void tell()
      }
    } catch (err) {
      if (err.status === 401) break
      if (err.status === undefined) link(false, t('offline'))
      await sleep(wait)
      wait = Math.min(wait * 1.6, 30_000)
    }
  }
  polling = false
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

// --- the voice -------------------------------------------------------------------

function voice() {
  const list = speechSynthesis.getVoices().filter((v) => v.lang.replace('_', '-').toLowerCase().startsWith(lang))
  const good = (v) => (/enhanced|premium|natural|neural|siri/i.test(v.name) ? 2 : 0) + (/google/i.test(v.name) ? 1 : 0) + (v.default ? 0.5 : 0)
  return list.sort((a, b) => good(b) - good(a))[0]
}

// Browsers stop in the middle of a long text, so it goes sentence by sentence.
function pieces(text) {
  const out = []
  for (const s of text.match(/[^.!?]+[.!?]*\s*/g) ?? [text]) {
    if (out.length && out.at(-1).length + s.length < 180) out[out.length - 1] += s
    else out.push(s)
  }
  return out
}

async function speak(text, mine) {
  $('say').textContent = text
  show('speaking')
  if (!('speechSynthesis' in window)) return
  speechSynthesis.cancel()
  for (const part of pieces(text)) {
    if (run !== mine) return
    await new Promise((done) => {
      const u = new SpeechSynthesisUtterance(part)
      u.lang = lang === 'nl' ? 'nl-NL' : 'en-US'
      const v = voice()
      if (v) u.voice = v
      // Some phones forget to say that a sentence ended.
      const limit = setTimeout(done, 3000 + part.length * 110)
      u.onend = u.onerror = () => { clearTimeout(limit); done() }
      speechSynthesis.speak(u)
    })
  }
}

let audio
function tone(...notes) {
  if (!audio) return
  notes.forEach((hz, i) => {
    const at = audio.currentTime + i * 0.11
    const osc = audio.createOscillator()
    const gain = audio.createGain()
    osc.frequency.value = hz
    gain.gain.setValueAtTime(0, at)
    gain.gain.linearRampToValueAtTime(0.12, at + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.0005, at + 0.2)
    osc.connect(gain).connect(audio.destination)
    osc.start(at)
    osc.stop(at + 0.22)
  })
}

// --- listening -------------------------------------------------------------------

/** Listens once. Gives what was said, or '' after silence. */
function hear(ms, partial, dictating) {
  return new Promise((done) => {
    const r = new Recognition()
    recognizer = r
    r.lang = lang === 'nl' ? 'nl-NL' : 'en-US'
    r.interimResults = true
    r.maxAlternatives = 1
    let text = ''
    let timer = setTimeout(() => r.stop(), ms)
    r.onresult = (e) => {
      text = [...e.results].map((x) => x[0].transcript).join(' ').trim()
      partial?.(text)
      // Someone who talks gets more time.
      clearTimeout(timer)
      timer = setTimeout(() => r.stop(), !dictating && QUICK.test(text) ? QUICK_MS : 12_000)
    }
    r.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { refused = true } }
    r.onend = () => { clearTimeout(timer); if (recognizer === r) recognizer = null; done(text) }
    try { r.start() } catch { clearTimeout(timer); done('') }
  })
}
let refused = false

function deaf() {
  recognizer?.abort()
  recognizer = null
}

// --- the conversation --------------------------------------------------------------

/** One conversation: say, listen, ask Atrium, until it is over or it stays silent. */
async function talk(first, spoken, question) {
  const mine = ++run
  deaf()
  speechSynthesis?.cancel()
  let text = first
  let asked = question
  if (spoken) await speak(spoken, mine)
  let silence = 0
  while (run === mine) {
    if (text === undefined) {
      if (!Recognition || refused) { if (refused) $('say').textContent = t('mic'); break }
      show('listening')
      tone(660, 880)
      $('you').textContent = ''
      const said = await hear(8000, (s) => { $('you').textContent = s }, asked === 'text')
      if (run !== mine) return
      if (!said) {
        // Traffic and wind: a question that is open is asked once more.
        if (asked && silence++ === 0) { await speak($('say').textContent, mine); continue }
        break
      }
      silence = 0
      text = said
    }
    show('thinking')
    $('you').textContent = text === NEW ? '' : text
    let out
    try {
      out = await api('api/turn', { text, client: device(), heard: heardId })
    } catch (err) {
      out = { say: err.status === undefined ? t('lost') : err.message, next: 'end' }
      if (err.status === undefined) link(false, t('offline'))
    }
    if (run !== mine) return
    text = undefined
    asked = out.ask
    if (out.say) await speak(out.say, mine)
    if (out.next === 'end') break
  }
  if (run === mine) rest()
}

/** Says news, and listens for what to do with it. */
async function tell() {
  if (state !== 'ready') return
  const next = waiting.shift()
  if (!next) return
  heardId = next.id
  tone(523, 659, 784)
  await sleep(200)
  await talk(undefined, next.say, next.ask)
}

/** Back to waiting: for news, for the name, or for a tap. */
function rest() {
  if (state === 'off') return
  if (auto && !waiting.length) { stop(); return }
  show('ready')
  tone(440)
  if (waiting.length) setTimeout(() => void tell(), 300)
  else if ($('wake').checked) void byName(run)
}

async function byName(mine) {
  let fast = 0
  while (run === mine && state === 'ready' && $('wake').checked && Recognition && !refused) {
    const began = Date.now()
    const said = await hear(50_000)
    if (run !== mine || state !== 'ready') return
    if (WAKE.test(said)) {
      const rest = said.replace(WAKE, '').replace(/^\W+/, '')
      void talk(rest || undefined) // only the name: the tone says that it is your turn
      return
    }
    fast = Date.now() - began < 1000 ? fast + 1 : 0
    await sleep(fast ? Math.min(400 * 2 ** fast, 15_000) : 150)
  }
}

function device() {
  let id = localStorage.getItem('device')
  if (!id) localStorage.setItem('device', (id = Math.random().toString(36).slice(2, 10)))
  return id
}

/** The first tap: only after that a browser lets a page make sound and use the microphone. */
function start() {
  audio ??= new (window.AudioContext ?? window.webkitAudioContext)()
  void audio.resume()
  speechSynthesis?.speak(new SpeechSynthesisUtterance(''))
  keepAwake()
  buttons()
  show('ready')
  void poll()
  setTimeout(() => void tell(), 800)
}

/** After a conversation that a notification started: the screen may go off again. */
function stop() {
  run++
  auto = false
  show('off')
  void lock?.release().catch(() => {})
  lock = null
  silent?.pause()
  // Tells Atrium that it is over, so that the next notification starts a new one.
  api('api/turn', { text: '@end', client: device(), heard: heardId }).catch(() => {})
}

/** A notification opened the page. Browsers allow sound without a tap for a page on the home screen. */
async function byItself() {
  if (auto || state !== 'off' || !key()) return
  auto = true
  audio ??= new (window.AudioContext ?? window.webkitAudioContext)()
  await Promise.race([audio.resume().catch(() => {}), sleep(500)])
  if (state !== 'off') return // tapped meanwhile
  if (audio.state !== 'running') {
    auto = false
    firstTap = NEW
    $('say').textContent = t('tapNews')
    return
  }
  waiting = [] // Atrium knows what is new
  start()
  void talk(NEW)
}

async function keepAwake() {
  try { lock = await navigator.wakeLock?.request('screen') } catch { lock = null }
}

// The button on earbuds is "play" or "pause", and goes to the page that plays something. So this
// plays silence.
function buttons() {
  if (silent) { silent.play().catch(() => {}); return }
  if (!('mediaSession' in navigator)) return
  const rate = 8000
  const size = rate * 12
  const wav = new DataView(new ArrayBuffer(44 + size))
  const put = (at, s) => [...s].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)))
  put(0, 'RIFF'); wav.setUint32(4, 36 + size, true); put(8, 'WAVEfmt '); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true)
  wav.setUint32(24, rate, true); wav.setUint32(28, rate, true); wav.setUint16(32, 1, true); wav.setUint16(34, 8, true); put(36, 'data'); wav.setUint32(40, size, true)
  new Uint8Array(wav.buffer, 44).fill(128)
  silent = new Audio(URL.createObjectURL(new Blob([wav.buffer], { type: 'audio/wav' })))
  silent.loop = true
  silent.play().catch(() => {})
  navigator.mediaSession.metadata = new MediaMetadata({ title: 'Atrium', artist: 'Handsfree', artwork: [{ src: 'icon.png', sizes: '256x256', type: 'image/png' }] })
  const press = () => { silent.play().catch(() => {}); tap() }
  for (const action of ['play', 'pause', 'nexttrack']) {
    try { navigator.mediaSession.setActionHandler(action, press) } catch { /* not on this browser */ }
  }
}

function tap() {
  if (!key()) return
  auto = false
  if (state === 'off') start()
  if (state === 'listening') {
    // Done talking: do not wait for the silence.
    recognizer?.stop()
    return
  }
  if (state === 'thinking') return
  // Talking through the voice stops it. After news it is about that news.
  if (!Recognition) { $('say').textContent = t('deaf'); $('text').focus(); return }
  void talk()
}

function show(next) {
  state = next
  document.body.dataset.state = next
  $('state').textContent = next === 'ready' && $('wake').checked ? t('readyWake') : t(next)
}

// --- the page ----------------------------------------------------------------------

function setLang(next) {
  lang = next
  document.documentElement.lang = lang
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t)
  $('text').placeholder = t('type')
  $('text').setAttribute('aria-label', t('type'))
  $('orb').setAttribute('aria-label', t('off'))
  $('chips').replaceChildren(...t('chips').map((c) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = c
    b.onclick = () => { if (state === 'off') start(); void talk(c) }
    return b
  }))
  for (const list of ['steps', 'autoIphone', 'autoAndroid']) $(list).replaceChildren(...t(list).map(([text, value]) => {
    const li = document.createElement('li')
    li.textContent = text
    if (!value) return li
    const full = value === '@url' ? `${location.origin}/api/turn` : value === '@key' ? `Bearer ${key()}` : value === '@start' ? `${location.origin}/?start=new` : value
    const code = document.createElement('code')
    code.textContent = value === '@key' ? 'Bearer ••••••••' : full
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.textContent = t('copy')
    copy.onclick = async () => {
      await navigator.clipboard.writeText(full)
      copy.textContent = t('copied')
      setTimeout(() => { copy.textContent = t('copy') }, 1500)
    }
    li.append(code, copy)
    return li
  }))
  show(state)
}

$('orb').onclick = tap
$('type').onsubmit = (e) => {
  e.preventDefault()
  const text = $('text').value.trim()
  if (!text || !key()) return
  $('text').value = ''
  if (state === 'off') start()
  void talk(text)
}
$('wake').checked = localStorage.getItem('wake') === 'yes'
$('wake').onchange = () => {
  localStorage.setItem('wake', $('wake').checked ? 'yes' : 'no')
  if (state === 'off') { if (key()) start() } else show(state)
  if (state === 'ready') { run++; deaf(); if ($('wake').checked) void byName(run) }
}
$('open-setup').onclick = () => $('setup').showModal()
$('forget').onclick = () => { localStorage.clear(); location.reload() }

// In a pocket nothing may be pressed by accident.
let holding
$('pocket').onclick = () => {
  if (state === 'off' && key()) start()
  $('dark').hidden = false
  void document.documentElement.requestFullscreen?.().catch(() => {})
}
$('dark').onpointerdown = () => {
  holding = setTimeout(() => { $('dark').hidden = true; if (document.fullscreenElement) void document.exitFullscreen() }, 2000)
}
$('dark').onpointerup = $('dark').onpointercancel = $('dark').onpointerleave = () => clearTimeout(holding)

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || state === 'off') return
  if (!lock || lock.released) void keepAwake()
  void poll()
})

setLang(lang)
if (!key()) link(false, t('key'))
else if (!Recognition) $('say').textContent = t('deaf')
if (key()) void poll()
// A shortcut on the home screen says at once what it is for; the tap for sound comes first.
document.body.addEventListener('click', (e) => {
  if (!firstTap || state !== 'off' || !key() || e.target.closest('footer, header, dialog')) return
  e.stopPropagation()
  const text = firstTap
  firstTap = ''
  if (text === NEW) waiting = []
  start()
  void talk(text)
}, { capture: true })

function opened(search) {
  const asked = new URLSearchParams(search)
  const say = asked.get('say')
  if (asked.get('start') === 'new') void byItself()
  else if (say === 'agent' || say === 'news') {
    if (state === 'off') firstTap = t(say)
    else void talk(t(say))
  }
}
const search = location.search
if (search) history.replaceState(null, '', location.pathname)
opened(search)
// A page that is open already is not loaded again, so a conversation goes on.
let first = true
window.launchQueue?.setConsumer(({ targetURL }) => {
  const again = !first || !search
  first = false
  if (targetURL && again) opened(new URL(targetURL).search)
})
