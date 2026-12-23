package handsfree

import (
	"regexp"
	"slices"
	"strings"
)

// What can be said besides messages and agents: everything about a chat, about mail, and about the
// window of Atrium itself.
const (
	Overview   Kind = "overview"    // who wrote, without the messages
	ReadAll    Kind = "read_all"    // every chat becomes read
	MarkUnread Kind = "mark_unread" // Who, or the chat in focus; so are the ones below
	Unarchive  Kind = "unarchive"
	Unpin      Kind = "unpin"
	Block      Kind = "block"
	Bookmark   Kind = "bookmark" // the message in focus
	Label      Kind = "label"    // Text is the name of the label
	Unlabel    Kind = "unlabel"
	Undo       Kind = "undo"
	Reminders  Kind = "reminders" // which there are
	Unremind   Kind = "unremind"  // Who, or the one that comes first
	Planned    Kind = "planned"   // messages that go out later
	Unplan     Kind = "unplan"
	Mail       Kind = "mail"        // unread mail
	MailTo     Kind = "mail_to"     // Rest or Who and Text
	MailSearch Kind = "mail_search" // Text
	Show       Kind = "show"        // the chat with Who in the window
	App        Kind = "app"         // Text is a command of the window
)

const (
	chatWord = `(?:chats?|gesprek(?:ken)?|appgroep|groep|groepsapp|conversation|group)`
	mailWord = `(?:e ?mails?|mails?|mailtjes?)`
	theChat  = `(?:(?:de|het|the|mijn|my)\s+)?(?:` + chatWord + `\s+(?:(?:met|van|with|from|of)\s+)?)?(?:(?:de|het|the)\s+)?`
	anyone   = theChat + `(?P<who>.+?)`
	// goTo is what comes before the name of a screen; it may be left out.
	goTo = `(?:(?:open|toon|laat|bekijk|ga|spring|schakel|start|show|go|switch|jump|view|breng)(?: (?:me|mij|even|maar))*(?: (?:naar|to))? |naar )?(?:(?:de|het|mijn|alle|the|my|all) )*`
	seen = `(?: (?:zien|openen|open|scherm|pagina|page|screen|overzicht))?`
)

// first come before the plain commands: they are about more, or about somebody by name.
var first = []rule{
	{ReadAll, re(`(?:markeer|zet|mark)\s+(?:(?:alles|alle|all|everything)(?:\s+(?:my|mijn|de|the))?(?:\s+(?:` + chatWord + `|berichten|messages))?)\s+(?:als\s+|op\s+|as\s+)?(?:gelezen|read)|(?:alles|everything)\s+(?:is\s+)?(?:gelezen|read)`)},
	{MarkRead, re(`(?:markeer|zet|mark)\s+` + anyone + `\s+(?:als|op|as)\s+(?:gelezen|read)`)},
	{MarkUnread, re(`(?:markeer|zet|mark)(?:\s+(?:als|op|as))?\s+(?:ongelezen|unread)`)},
	{MarkUnread, re(`(?:markeer|zet|mark)(?:\s+` + anyone + `)?(?:\s+(?:als|op|as))?\s+(?:ongelezen|unread)`)},
	{Unarchive, re(`(?:haal|zet|take|move|bring)\s+` + anyone + `\s+(?:(?:terug\s+)?uit\s+(?:het\s+)?archief|(?:out of|from)\s+(?:the\s+)?archive|terug\s+in\s+(?:de\s+|mijn\s+)?inbox|back\s+to\s+(?:the\s+|my\s+)?inbox)`)},
	{Unarchive, re(`(?:unarchive|dearchiveer)(?:\s+` + anyone + `)?`)},
	{Unpin, re(`(?:unpin(?:\s+` + anyone + `)?|(?:maak|haal)\s+` + anyone2 + `\s+los|losmaken)`)},
	{Unmute, re(`(?:unmute\s+` + anyone + `|(?:zet\s+)?(?:het\s+)?geluid\s+(?:van|voor|bij)\s+` + anyone2 + `\s+(?:weer\s+)?aan|(?:zet\s+)?` + anyone3 + `\s+niet\s+(?:meer|langer)\s+(?:dempen|op stil))`)},
}

const (
	// The same name cannot be used twice in one expression, so there are more of them.
	anyone2 = theChat + `(?P<who2>.+?)`
	anyone3 = theChat + `(?P<who3>.+?)`
)

// ahead come before the rules for messages, which would take them for something else.
var ahead = []rule{
	{Overview, re(`(?:van\s+wie(?:\s+allemaal)?(?:\s+(?:heb|had|kreeg)\s+ik\s+.*|\s+(?:zijn|is)\s+.*)?|(?:geef\s+(?:me\s+)?)?(?:een\s+)?(?:kort\s+)?overzicht|hoeveel\s+(?:nieuwe\s+|ongelezen\s+)?(?:berichten|appjes)(?:\s+(?:heb\s+ik|zijn\s+er))?|who\s+(?:wrote|texted|messaged)(?:\s+me)?|who\s+are\s+(?:they|the\s+messages)\s+from|(?:give\s+me\s+)?(?:an\s+)?overview|how\s+many\s+(?:new\s+|unread\s+)?messages(?:\s+do\s+i\s+have)?)`)},

	{Reminders, re(`(?:(?:wat\s+zijn|welke|lees|vertel|noem|geef|what\s+are|which|read|list|tell\s+me)\s+)?(?:(?:mijn|my|de|the|alle|all)\s+)*(?:herinneringen|reminders)(?:\s+(?:heb\s+ik|staan\s+er|zijn\s+er|voor|do\s+i\s+have|are\s+there))?(?:\s+(?:nog|open|klaar))*`)},
	{Unremind, re(`(?:verwijder|annuleer|schrap|wis|cancel|delete|remove)\s+(?:(?:de|mijn|die|the|my|that)\s+)?(?:(?:eerste|volgende|laatste|first|next|last)\s+)?(?:herinnering|reminder)(?:\s+(?:aan|voor|over|van|met|about|for|of|with)\s+(?P<who>.+?))?`)},
	{Planned, re(`(?:(?:welke|wat|which|what)\s+(?:berichten\s+|messages\s+)?(?:staan?|heb\s+ik|zijn|are|is|do\s+i\s+have)\s+(?:er\s+)?(?:nog\s+)?(?:gepland|klaar(?:gezet)?|scheduled|planned)|(?:(?:lees|toon|noem|read|list)\s+)?(?:(?:mijn|de|my|the)\s+)?(?:geplande|scheduled|planned)\s+(?:berichten|appjes|messages))`)},
	{Unplan, re(`(?:verwijder|annuleer|schrap|wis|cancel|delete|remove)\s+(?:(?:het|mijn|dat|the|my|that)\s+)?(?:geplande|klaargezette|scheduled|planned)\s+(?:bericht(?:je)?|appje|message)(?:\s+(?:aan|naar|voor|bij|to|for)\s+(?P<who>.+?))?`)},

	{Unlabel, re(`(?:haal|verwijder|remove|take)\s+(?:(?:het|the)\s+)?label\s+(?P<text>.+?)(?:\s+(?:van|bij|from|off)\s+(?P<who>.+?))?(?:\s+(?:weg|eraf|af))?`)},
	{Label, re(`(?:zet|plak|doe|voeg|put|add)\s+(?:(?:het|the)\s+)?label\s+(?P<text>.+?)(?:\s+(?:op|bij|aan|toe\s+aan|on|to)\s+(?P<who>.+?))?(?:\s+toe)?`)},
	{Label, re(`(?:geef|give)\s+(?P<who>.+?)\s+(?:(?:het|the)\s+)?label\s+(?P<text>.+?)`)},
	{Label, re(`label\s+(?P<who>.+?)\s+(?:als|met|as|with)\s+(?P<text>.+?)`)},

	{Mail, re(`(?:(?:lees|check|bekijk|vertel|geef|hoor|read|tell\s+me)\s+(?:(?:me|mij|mijn|de|het|my|the|al|alle|all)\s+)*(?:nieuwe\s+|ongelezen\s+|laatste\s+|new\s+|unread\s+|latest\s+)?` + mailWord + `(?:\s+voor)?|(?:heb\s+ik|is\s+er|zijn\s+er|do\s+i\s+have|is\s+there|are\s+there|any)?\s*(?:nog\s+|any\s+|een\s+)?(?:nieuwe\s+|ongelezen\s+|new\s+|unread\s+)?` + mailWord + `(?:\s+(?:voor\s+mij|binnen(?:gekomen)?|gekregen))?|(?:wat|what)\s+(?:is\s+er\s+|staat\s+er\s+|zit\s+er\s+|is\s+)?(?:nieuw\s+|new\s+)?in\s+(?:mijn|de|my|the)\s+(?:mail|mailbox|postvak|inbox\s+van\s+mijn\s+mail))`)},
	{MailSearch, re(`(?:zoek|vind|search|find|lees|read)\s+(?:(?:de|het|een|mijn|naar|for|the|an?|my|laatste|last|latest)\s+)*` + mailWord + `\s+(?:(?:van|over|met|op|from|about|with|for)\s+)(?P<text>.+)`)},
	{MailSearch, re(`(?:zoek|search)\s+(?:in|op)\s+(?:mijn\s+|de\s+|my\s+|the\s+)?` + mailWord + `\s+(?:naar\s+|op\s+|for\s+)?(?P<text>.+)`)},
	{MailTo, re(`(?:stuur|schrijf|maak|verstuur|send|write)\s+(?:(?:een|a|an)\s+)?(?:nieuwe?\s+|new\s+)?` + mailWord + `(?:\s+(?:naar|aan|voor|to)\s+(?P<rest>.+))?`)},
	{MailTo, re(`(?:stuur|schrijf|send|write)\s+(?P<who>\S+(?:\s+\S+){0,3}?)\s+(?:een|an?)\s+` + mailWord + `(?:[ ,:]+(?P<text>.+))?`)},
	{MailTo, re(`(?:mail|e-?mail)\s+(?:(?:naar|aan|to)\s+)?(?P<rest>.+)`)},

	{Show, re(`(?:open|toon|show|laat|ga\s+naar|go\s+to)\s+(?:me\s+)?(?:(?:de|het|the)\s+)?` + chatWord + `\s+(?:met|van|with|from|of)\s+(?P<who>.+?)(?:\s+zien)?`)},
	{Show, re(`(?:open|toon|show|laat|bekijk)\s+(?:me\s+)?(?P<who>(?:dit|deze|die|het|this|that|the)(?:\s+(?:` + chatWord + `|` + mailWord + `))?|(?:het|dit|the|this)\s+bericht)(?:\s+zien)?`)},
	{Delete, re(`(?:verwijder|wis|gooi|delete|remove|trash)(?:\s+(?:deze|dit|die|dat|de|het|this|that|the|it))?(?:\s+` + mailWord + `)?(?:\s+weg)?`)},
	{Block, re(`(?:blokkeer|block)(?:\s+` + anyone + `)?`)},
}

// behind come after them.
var behind = []rule{
	{Bookmark, re(`(?:bewaar|bookmark|save|sla)\s+(?:(?:dit|deze|die|het|dat|this|that|the|it)\s*)?(?:bericht(?:je)?|appje|message|mail)?(?:\s+op)?`)},
	{Archive, re(`(?:archiveer|archive)\s+` + anyone)},
	{Pin, re(`(?:pin|zet|maak)\s+` + anyone + `\s+(?:vast|bovenaan|on\s+top|to\s+the\s+top)(?:\s+bovenaan)?|pin\s+` + anyone2)},
	{Mute, re(`(?:demp|mute|zet)\s+` + anyone + `(?:\s+(?:op\s+)?(?:stil|gedempt|dempen))?`)},
	{Show, re(`(?:open|toon|show|ga\s+naar|go\s+to|laat|bekijk|spring\s+naar|jump\s+to)\s+(?:me\s+)?` + anyone + `(?:\s+zien)?`)},
	{Read, re(`(?:lees|read)\s+` + anyone + `(?:\s+voor)?`)},
}

// fromWindow are the ways to name a screen or a setting. The names are ids of the window, see
// features/voiceCommands.ts. They match on folded text.
var fromWindow = func() []struct {
	id string
	re *regexp.Regexp
} {
	var out []struct {
		id string
		re *regexp.Regexp
	}
	for _, line := range strings.Split(strings.TrimSpace(windowWords), "\n") {
		id, words, _ := strings.Cut(strings.TrimSpace(line), "=")
		pattern := goTo + `(?:` + words + `)` + seen
		if exact, ok := strings.CutPrefix(words, "!"); ok { // the whole sentence, without a verb in front
			pattern = `(?:` + exact + `)`
		}
		out = append(out, struct {
			id string
			re *regexp.Regexp
		}{id, re(pattern)})
	}
	return out
}()

const windowWords = `
settings-accounts=instellingen (?:voor |van )?accounts|accounts? settings
settings-appearance=instellingen (?:voor |van )?(?:het )?(?:uiterlijk|weergave|vormgeving)|appearance(?: settings)?|uiterlijk
settings-privacy=(?:instellingen (?:voor |van )?)?privacy(?: ?instellingen| settings)?
settings-notifications=instellingen (?:voor |van )?(?:meldingen|notificaties)|(?:meldingen|notificatie) ?instellingen|notification settings
settings-writing=instellingen (?:voor |van )?(?:schrijven|labels)|writing settings|label settings
settings-shortcuts=instellingen (?:voor |van )?sneltoetsen
settings-extras=instellingen (?:voor |van )?(?:ai|spraak)|(?:ai|speech) settings
settings-system=(?:instellingen (?:voor |van )?(?:het )?systeem|systeem ?instellingen|system settings)
settings-handsfree=(?:instellingen (?:voor |van )?hands ?free|hands ?free(?: ?instellingen| settings))
settings=instellingen|voorkeuren|settings|preferences
go-mail=!(?:open|toon|ga naar|naar|bekijk|schakel naar|show|go to|switch to)(?: (?:de|het|mijn|the|my))? (?:e ?mail|mail|mailbox|postvak(?: in)?|mails)
mail-page-today=(?:mail )?(?:van |voor )?vandaag in (?:de |mijn )?mail|mail today
mail-page-outbox=(?:mail )?(?:postvak uit|outbox)
mail-page-newsletters=nieuwsbrieven|newsletters
mail-page-waiting=mails? (?:die )?(?:wachten|zonder antwoord)|mail waiting(?: for an answer)?
today=vandaag|dag ?overzicht|today
show-unread=!(?:open|toon|ga naar|laat|show|go to|filter)(?: (?:me|de|het|mijn|alle|alleen|the|my|all|only))* (?:ongelezen|unread)(?: (?:chats|gesprekken|berichten|messages))?(?: zien)?
show-later=(?:chats|gesprekken) voor later|uitgestelde? (?:chats|gesprekken)|snoozed(?: chats)?
show-people=(?:alleen )?(?:mensen|personen|people)
show-groups=(?:alleen )?(?:groepen|groups)
show-channels=(?:alleen )?(?:kanalen|channels)
show-drafts=(?:concepten|drafts)
show-unanswered=(?:onbeantwoorde?|unanswered)(?: (?:chats|gesprekken|berichten|messages))?
show-low=lage prioriteit|low priority(?: chats)?
show-requests=(?:bericht ?verzoeken|message requests|verzoeken|requests)
show-archived=(?:gearchiveerde?|archived)(?: (?:chats|gesprekken))?|archief|archive
inbox=!(?:(?:open|toon|laat|ga(?: terug)? naar|terug naar|naar|show|go to|back to|go back to|switch to)(?: (?:me|de|het|mijn|al|alle|the|my|all))* )(?:inbox|chats|gesprekken|berichten|messages|whole inbox)(?: zien)?|alle (?:chats|gesprekken)|all chats
next-unread=(?:volgende|eerstvolgende|next) (?:ongelezen|unread)(?: (?:chat|gesprek|bericht|message))?
next-chat=(?:volgende|next) (?:chat|gesprek|conversation)
previous-chat=(?:vorige|previous) (?:chat|gesprek|conversation)
back=!(?:ga )?(?:een )?(?:stap )?terug|(?:naar )?(?:het )?vorige? (?:scherm|pagina)|(?:go )?back|previous (?:screen|page)
forward=!(?:ga )?(?:een )?(?:stap )?vooruit|go forward
dark=!(?:(?:zet|doe|maak|schakel|ga|turn|switch|use|gebruik|go)(?: (?:naar|de|het|op|to|on|the|atrium|scherm|app|in))* )?(?:donkere? (?:modus|thema|stand|mode)|dark (?:mode|theme)|donker|dark|nacht ?modus|night mode)(?: (?:aan|in|on))?|(?:(?:zet|doe|schakel|turn)(?: (?:de|het|the))? )?(?:lichte? (?:modus|thema)|light mode) (?:uit|off)|turn off light mode
light=!(?:(?:zet|doe|maak|schakel|ga|turn|switch|use|gebruik|go)(?: (?:naar|de|het|op|to|on|the|atrium|scherm|app|in))* )?(?:lichte? (?:modus|thema|stand|mode)|light (?:mode|theme)|licht|light)(?: (?:aan|in|on))?|(?:(?:zet|doe|schakel|turn)(?: (?:de|het|the))? )?(?:donkere? (?:modus|thema)|dark mode) (?:uit|off)|turn off dark mode
theme-system=!(?:(?:zet|gebruik|use|follow|volg)(?: (?:het|the))? )?(?:thema van (?:het |mijn )?systeem|systeem ?thema|system theme)
text-bigger=!(?:(?:maak|zet|make) )?(?:(?:de |the )?(?:tekst|letters?|text|font) (?:wat |iets |a bit )?(?:groter|bigger|larger)|(?:grotere?|bigger|larger) (?:tekst|letters?|text)|zoom in|inzoomen)
text-smaller=!(?:(?:maak|zet|make) )?(?:(?:de |the )?(?:tekst|letters?|text|font) (?:wat |iets |a bit )?(?:kleiner|smaller)|(?:kleinere?|smaller) (?:tekst|letters?|text)|zoom (?:out|uit)|uitzoomen)
text-reset=!(?:(?:maak|zet|make) )?(?:(?:de |the )?(?:tekst|text)(?: weer| back)?(?: to)? (?:normaal|normal)|(?:normale|normal) (?:tekst(?:grootte)?|text(?: size)?))
quiet-1h=!(?:zet |pauzeer |demp |stop |pause |mute |turn off )(?:(?:de|alle|mijn|the|all|my) )*(?:meldingen|notificaties|notifications)(?: (?:uit|stil))?(?: (?:voor|for))? (?:een|1|one|an) (?:uur|uurtje|hour)
quiet-on=!(?:zet |pauzeer |demp |stop |pause |mute |turn off |turn )(?:(?:de|alle|mijn|the|all|my) )*(?:meldingen|notificaties|notifications)(?: (?:uit|stil|off))?|(?:zet )?(?:niet storen|do not disturb)(?: (?:aan|on))?|stoor me niet
quiet-off=!(?:zet |turn |resume |hervat )(?:(?:de|alle|mijn|the|all|my) )*(?:meldingen|notificaties|notifications)(?: (?:weer|back))*(?: (?:aan|on))?|(?:zet )?(?:niet storen|do not disturb) (?:uit|off)
bookmarks=(?:bewaarde|opgeslagen|saved) (?:berichten|messages)|bookmarks
reminders=!(?:open|toon|show)(?: (?:de|mijn|alle|the|my|all))* (?:herinneringen|reminders)(?: zien)?
all-files=(?:bestanden|files|foto s|fotos|photos|foto s en bestanden)(?: van alle (?:chats|gesprekken)| of all chats)?
stats=(?:statistieken|cijfers|statistics|stats|numbers)
shortcuts=(?:sneltoetsen|keyboard shortcuts|shortcuts)
new-chat=!(?:(?:start|open|begin|maak|new|nieuw)(?: (?:een|a))? )?(?:nieuwe?|new) (?:chat|gesprek|groep|group|conversation)
add-account=!(?:voeg|add|koppel|connect)(?: (?:een|an|a|nieuw|new))* account(?: toe)?
archive-read=!(?:archiveer|archive) (?:alles|alle|all|everything)(?: (?:(?:wat|dat|that) )?(?:ik )?(?:gelezen|read)(?: (?:is|heb|gesprekken|chats))?| (?:gelezen|read) (?:gesprekken|chats))?
scroll-up=!(?:scroll )?(?:(?:een stuk |een beetje |a bit )?(?:omhoog|naar boven|up)|higher)|scroll (?:hoger|terug)
scroll-down=!(?:scroll )?(?:(?:een stuk |een beetje |a bit )?(?:omlaag|naar beneden|down)|lower)|scroll(?: verder| lager)?
scroll-end=!(?:scroll |ga |spring |go |jump )?(?:(?:helemaal )?naar (?:het einde|onderen|het laatste bericht|de laatste berichten)|helemaal naar beneden|to the (?:end|bottom|latest(?: message)?))
close=!(?:sluit|close|sluiten)(?: (?:dit|deze|het|de|that|this|the|it))?(?: (?:venster|scherm|paneel|dialog|window|panel))?|(?:doe )?(?:dit |het )?(?:venster )?dicht
window=(?:dit |this )?(?:gesprek |chat )?in (?:een )?(?:eigen|nieuw|its own|own|a new) (?:venster|window)
focus-on=!(?:verberg|hide|sluit) (?:de |the )?(?:lijst|gesprekkenlijst|inbox|list)|volledig scherm|full screen|focus(?: ?modus| mode)?
focus-off=!(?:toon|show|open) (?:de |the )?(?:lijst|gesprekkenlijst|list)
faster=!(?:(?:praat|spreek|lees|talk|speak|read|ga)(?: (?:maar|wat|iets|een beetje|a bit))* )?(?:sneller|faster|quicker)
slower=!(?:(?:praat|spreek|lees|talk|speak|read|ga)(?: (?:maar|wat|iets|een beetje|a bit))* )?(?:langzamer|trager|rustiger|slower)
hands-off=!(?:zet |schakel |turn |switch )?hands ?free (?:uit|off)|(?:zet |schakel |turn |switch )(?:off |uit )?hands ?free(?: uit)?
`

// windowNames are the ids in a row, for the AI service.
var windowNames = func() string {
	ids := make([]string, len(fromWindow))
	for i, w := range fromWindow {
		ids[i] = w.id
	}
	return strings.Join(ids, ", ")
}()

// itself is a chat without a name: the one that it is about already.
var itself = re(`(?:(?:dit|deze|die|dat|het|de|this|that|the|it)\s*)?(?:` + chatWord + `|` + mailWord + `|bericht(?:je)?|appje|message|persoon|person|one)?`)

var undoes = re(`(?:maak (?:dat |dit |het |de laatste actie )?ongedaan|(?:draai|zet) (?:dat |dit |het )?(?:weer )?terug|ongedaan maken|herstel(?: (?:dat|dit|het))?|undo(?: (?:that|this|it|the last action))?)`)

// parseFirst tries what has to come before everything else. Text is tidy, f is the folded text.
func parseFirst(text, f string) (Intent, bool) {
	if undoes.MatchString(f) {
		return Intent{Kind: Undo}, true
	}
	return named(first, text)
}

func parseWindow(f string) (Intent, bool) {
	for _, w := range fromWindow {
		if w.re.MatchString(f) {
			return Intent{Kind: App, Text: w.id}, true
		}
	}
	return Intent{}, false
}

func named(rules []rule, text string) (Intent, bool) {
	for _, r := range rules {
		m := r.re.FindStringSubmatch(text)
		if m == nil {
			continue
		}
		in := Intent{Kind: r.kind}
		for i, group := range r.re.SubexpNames() {
			v := strings.TrimRight(strings.TrimSpace(m[i]), ".,!? ")
			switch {
			case v == "":
			case strings.HasPrefix(group, "who"):
				in.Who = v
			case group == "text":
				in.Text = strings.TrimSpace(m[i])
			case group == "rest":
				in.Rest = strings.TrimSpace(m[i])
			}
		}
		if in.settleNamed() {
			return in, true
		}
	}
	return Intent{}, false
}

var aboutAgent = regexp.MustCompile(`(?i)^` + agent + `\b`)

func (in *Intent) settleNamed() bool {
	switch in.Kind {
	case MailTo:
		in.Clause = that.MatchString(in.Text)
		in.Text = strings.TrimSpace(that.ReplaceAllString(in.Text, ""))
		return true
	case Label, Unlabel, MailSearch:
		in.Text = strings.TrimRight(in.Text, ".,!? ")
		if itself.MatchString(fold(in.Who)) {
			in.Who = ""
		}
		return in.Text != ""
	case Delete:
		in.This = true
		return true
	case Unremind, Unplan, Overview, Reminders, Planned, Mail, ReadAll, Bookmark:
		return true
	case Mute:
		in.Who, in.When = nameAndTime(in.Who)
		if strings.HasPrefix(fold(in.Who), "meldingen") {
			return false
		}
	}
	if in.Who == "" || itself.MatchString(fold(in.Who)) || sameOne.MatchString(fold(in.Who)) {
		in.Who = ""
		return in.Kind != Read && in.Kind != Mute
	}
	if aboutAgent.MatchString(in.Who) {
		return false
	}
	// Only a name that is known makes this a command.
	in.Loose = true
	return true
}

// nameAndTime cuts "Familie tot morgen" in two.
func nameAndTime(s string) (who, when string) {
	words := strings.Fields(s)
	for i := 1; i < len(words); i++ {
		if when = strings.Join(words[i:], " "); looksLikeTime(when) {
			return strings.Join(words[:i], " "), when
		}
	}
	return s, ""
}

// chains are the commands that can be said in one breath: they need no more words and no yes.
var chains = []Kind{News, Next, Repeat, More, React, MarkRead, MarkUnread, Archive, Unarchive, Mute, Unmute, Pin, Unpin, Bookmark, Undo, Read, Show, App, Mail, Agents, Stop}

var thenWord = regexp.MustCompile(`(?i)\s*(?:,|\s(?:en|and|then|daarna)\b)(?:\s+(?:dan|then|daarna|ook|also|and|en)\b)*\s+`)

// several takes "archiveer dit en volgende" apart. One part that is no plain command makes it one
// sentence again.
func several(text string) []Intent {
	parts := thenWord.Split(tidy(text), -1)
	if len(parts) < 2 || len(parts) > 4 {
		return nil
	}
	var out []Intent
	for _, p := range parts {
		in := Parse(p)
		if !slices.Contains(chains, in.Kind) {
			return nil
		}
		out = append(out, in)
	}
	return out
}
