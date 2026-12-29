package handsfree

import (
	"regexp"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"
)

// Kind is what someone wants.
type Kind string

const (
	Unknown  Kind = ""
	News     Kind = "news"     // what came in
	Read     Kind = "read"     // the chat with Who
	More     Kind = "more"     // the rest of a long text
	Next     Kind = "next"     // skip to the next message
	Repeat   Kind = "repeat"   // say it again
	Send     Kind = "send"     // Text to Who, perhaps later (When)
	Reply    Kind = "reply"    // Text to the chat in focus
	React    Kind = "react"    // Emoji on the message in focus
	Edit     Kind = "edit"     // the last own message becomes Text
	Delete   Kind = "delete"   // the last own message
	Forward  Kind = "forward"  // what is in focus to Who; empty is where it came from
	Agent    Kind = "agent"    // a new task (Text) for a coding agent; This: with the message in focus
	AgentTo  Kind = "agent_to" // Text to the agent in focus
	Agents   Kind = "agents"   // how the agents are doing
	Result   Kind = "result"   // the answer of the last agent
	MarkRead Kind = "mark_read"
	Archive  Kind = "archive"
	Mute     Kind = "mute"
	Unmute   Kind = "unmute"
	Pin      Kind = "pin"
	Remind   Kind = "remind"
	Search   Kind = "search"
	Yes      Kind = "yes"
	No       Kind = "no"
	Stop     Kind = "stop"
	Help     Kind = "help"
)

// Intent is an utterance that was understood.
type Intent struct {
	Kind  Kind   `json:"kind"`
	Who   string `json:"who,omitempty"`
	Text  string `json:"text,omitempty"`
	When  string `json:"when,omitempty"`
	Emoji string `json:"emoji,omitempty"`
	// Rest holds a name and a text that were said without anything between them.
	Rest string `json:"-"`
	// This is set when the message in focus goes along.
	This bool `json:"this,omitempty"`
	// Clause is set when Text came after "dat".
	Clause bool `json:"-"`
	// Loose is set when this is only a command if Who is somebody.
	Loose bool `json:"-"`
}

const (
	// t3 is how dictation writes "T3 Code".
	t3    = `(?:(?:[td]|tea|tee|thee|the)[ -]?(?:3|drie|three|tree)(?:[ -]?(?:code|coat|koot|kood|co))?|t3code)`
	agent = `(?:(?:de|het|een|mijn|the|an?|my|die|that)\s+)?(?:nieuwe?\s+|new\s+|coding\s+)?(?:` + t3 + `|agents?|ai[ -]agents?)`
	this  = `(?:dit|deze|die|dat|het|this|that|it)`
	note  = `(?:bericht(?:je|en)?|app(?:je|jes)?|whats ?app(?:je)?|chat|antwoord|resultaat|message|text|answer|result|reply|dm|sms(?:je)?)`
	give  = `(?:stuur|zend|verstuur|send|forward|geef|gooi|zet|breng|pass|give)`
	soft  = `(?:\s+(?:even|maar|nu|dan|eens|gewoon|direct|meteen|door|terug|on|over|back|just))*`
)

// phrase is a whole command. It is made when something is said for the first time: there are more than
// a hundred, every start of the core would wait for them, and most people never talk to Atrium.
type phrase struct {
	text string
	once sync.Once
	made *regexp.Regexp
}

func re(s string) *phrase { return &phrase{text: `(?is)^` + s + `[.,!?\s]*$`} }

func (p *phrase) regexp() *regexp.Regexp {
	p.once.Do(func() { p.made = regexp.MustCompile(p.text) })
	return p.made
}

func (p *phrase) MatchString(s string) bool            { return p.regexp().MatchString(s) }
func (p *phrase) FindStringSubmatch(s string) []string { return p.regexp().FindStringSubmatch(s) }
func (p *phrase) SubexpNames() []string                { return p.regexp().SubexpNames() }

type rule struct {
	kind Kind
	re   *phrase
}

// closed are commands without words of the person in them. They match without punctuation.
var closed = []rule{
	{Yes, re(`(?:(?:ja|ya|jawel|jep|jup|yes|yep|yeah|yup|sure|oke|okee|ok|okay|prima|goed|zeker|klopt|correct|akkoord|perfect|top)\s*)*(?:ja|ya|jawel|jep|jup|yes|yep|yeah|yup|sure|oke|okee|ok|okay|prima|is goed|goed(?: zo)?|zeker|dat klopt|klopt(?: helemaal)?|correct|akkoord|perfect|top|(?:doe|verstuur|stuur|send|do) (?:dat |het |hem |maar |it |that )*(?:maar|it|that)|verstuur|verstuur (?:het|dit)|versturen|stuur (?:het|dit)|verzend(?:en)?|send)`)},
	{No, re(`(?:nee|nej|nope|no|neen|niet (?:doen|versturen|sturen)|annuleer|annuleren|cancel(?: it| that)?|laat (?:het )?maar(?: zitten)?|verkeerd|fout|klopt niet|dat klopt niet|toch niet|never ?mind|dont(?: send(?: it)?)?|wrong)(?: (?:laat maar|annuleer|cancel|toch niet|niet (?:doen|versturen)|dont|dankje(?:wel)?|bedankt|thanks|thank you))*`)},
	{Stop, re(`(?:stop|stoppen|klaar|ik ben klaar|dat was (?:het|alles)|dat is alles|niks(?: meer)?|niets(?: meer)?|doei|tot later|tot straks|bedankt|dank ?je(?: ?wel)?|thats (?:all|it)|nothing(?: else)?|im done|done|bye|goodbye|quit|exit|thanks|thank you|stop met luisteren|stop listening|stil)`)},
	{Help, re(`(?:help|hulp|wat kan (?:ik|je|jij)(?: allemaal)?(?: zeggen| vragen| doen)?|welke commandos(?: zijn er| ken je)?|what can (?:i|you) (?:say|do))`)},
	{Repeat, re(`(?:herhaal(?: (?:dat|dit|het|bericht|het bericht))?(?: nog(?: een keer| eens))?|nog (?:een keer|eens)|zeg (?:dat|het) nog (?:eens|een keer)|wat zei je|wat zeg je|repeat(?: that| it)?|say (?:that|it) again|again|what did you say|pardon|sorry)`)},
	{More, re(`(?:lees|vertel|read|tell me|geef)?\s*(?:me |mij )?(?:alles|verder|de rest|het hele (?:bericht|antwoord|verhaal)|het volledige antwoord|meer|everything|more|the rest|it all|the full answer|the whole thing|ga door|ga verder|go on|continue)(?: voor)?`)},
	{Next, re(`(?:(?:de |het |the )?(?:volgende|next)(?: (?:bericht|appje|message|one))?|sla (?:over|dit over|deze over)|overslaan|skip(?: (?:it|this))?)`)},
	{News, re(`(?:wat (?:heb ik|is er|zijn mijn|zijn er|zijn de)\s+(?:allemaal )?(?:gemist|nieuw|binnengekomen|gebeurd|(?:nieuwe|ongelezen|laatste) (?:berichten|appjes))|(?:heb ik|zijn er|is er|do i have|are there|any)?\s*(?:nog |any )?(?:iets nieuws|nieuws|(?:nieuwe|ongelezen|new|unread) (?:berichten|appjes|apps|messages|texts))|(?:lees|read|check|bekijk|geef|vertel)(?: (?:me|mij|mijn|my|de|the|al|all|alle))*\s+(?:nieuwe |ongelezen |new |unread |laatste )?(?:berichten|appjes|apps|messages|texts|inbox)(?: voor)?|(?:mijn )?(?:berichten|appjes|messages|inbox|update|bijpraten|praat me bij|catch me up|briefing)|what did i miss|whats new|what is new|any news|wie heeft (?:mij |me |er )?(?:ge(?:appt|stuurd|schreven)|een bericht gestuurd)|heeft er iemand (?:iets )?ge(?:appt|stuurd))`)},
	{Agents, re(`(?:(?:hoe (?:staat|gaat|ver|is)|hows|how is|how are|wat is de status|whats the status|status|is|zijn|are|wat (?:doet|doen))\b.*\b(?:` + t3 + `|agents?)\b.*|(?:mijn |my )?agents?|(?:welke|which) agents.*|(?:wat (?:is|was) (?:de|zijn|je) vraag|whats the question|what (?:is|was) the question)|(?:wat (?:vraagt|vroeg|wil)|what does)\b.*\b(?:` + t3 + `|agents?)\b(?: (?:weten|van me|want|ask|want to know|need))?)`)},
	{Result, re(`(?:wat (?:zei|zegt|antwoordde|schreef|is het antwoord van|heeft)|lees|read|what did|what does|whats the answer of)\b.*\b(?:` + t3 + `|agents?)\b.*`)},
	{MarkRead, re(`(?:markeer|zet|mark)\b.*\b(?:gelezen|read)`)},
	{Archive, re(`(?:archiveer|archive)(?: (?:dit|deze|die|het|this|that|it|deze chat|dit gesprek|this chat))?`)},
	{Unmute, re(`(?:(?:zet )?(?:het |de )?geluid (?:weer )?aan|unmute(?: (?:it|this(?: chat)?))?|dempen uit)`)},
	{Pin, re(`(?:pin|zet vast|maak vast)(?: (?:dit|deze|die|het|this|that|it|deze chat|dit gesprek|this chat))?(?: vast)?`)},
	{React, re(`(?:vind|i) (?:dit |het |dat )?(?:leuk|like (?:this|it|that))|like (?:dit|het|this|that|it)|like`)},
}

const later = `(?P<when>(?:over|om|morgen\w*|overmorgen|vandaag|vanavond|vanmiddag|vannacht|straks|(?:maan|dins|woens|donder|vrij|zater|zon)dag\w*|in|at|on|tomorrow|tonight|today|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b.*?)`

// open are commands with words of the person in them. The first that matches wins.
var open = []struct {
	rule
	this bool
}{
	{rule{Agent, re(give + `\s+` + this + `(?:\s+` + note + `)?` + soft + `\s+(?:naar|aan|in|to)\s+` + agent + `\b[ ,.:]*(?P<text>.*)`)}, true},
	{rule{Agent, re(`(?:laat|vraag|let|have|ask)\s+(?:aan\s+)?` + agent + `\s+(?:(?:om|to)\s+)?(?:naar\s+)?(?:` + this + `(?:\s+` + note + `)?)\s+(?P<text>(?:te\s+)?(?:doen|bekijken|kijken|oplossen|fixen|maken|bouwen|uitzoeken|look at|fix|do|solve|handle|build)\b.*)`)}, true},
	{rule{AgentTo, re(`(?:antwoord|reageer|reply|answer|respond|zeg terug|ga verder|continue|stuur terug)` + soft + `\s+(?:(?:aan|tegen|naar|met|to|with)\s+)?` + agent + `\b[ ,.:]*(?P<text>.*)`)}, false},
	{rule{AgentTo, re(`(?:zeg|vertel|say|tell)` + soft + `\s+(?:(?:tegen|aan|to)\s+)?` + agent + `\b[ ,.:]*(?P<text>.*)`)}, false},
	{rule{Agent, re(`(?:start|begin|maak|open|launch|create|new|nieuwe?)(?:\s+(?:een|a|an))?\s+(?:nieuwe?\s+|new\s+)?(?:` + agent + `|(?:taak|opdracht|task)(?:\s+(?:in|voor|bij|for)\s+` + agent + `)?)\b(?:\s+(?:op|up))?[ ,.:]*(?P<text>.*)`)}, false},
	{rule{Agent, re(`(?:vraag|laat|ask|let|have|geef)(?:\s+(?:eens|even|maar))?\s+(?:(?:aan|to)\s+)?` + agent + `\b[ ,.:]*(?P<text>.*)`)}, false},

	{rule{Remind, re(`(?:herinner|remind)(?:\s+(?:mij|me))?(?:\s+(?:hier\s?aan|er\s?aan|aan\s+(?:dit|deze|dat)(?:\s+` + note + `)?|(?:of|about)\s+(?:this|it|that)))?(?:[ ,]+(?P<when>.+?))?(?:\s+(?:hier\s?aan|er\s?aan|aan))?`)}, false},
	{rule{Remind, re(`(?:snooze|later|straks)(?:\s+` + this + `)?(?:\s+(?P<when>.+))?`)}, false},

	{rule{Forward, re(give + `\s+` + this + `(?:\s+` + note + `)?` + soft + `\s+(?:naar|aan|to)\s+(?P<who>.+)`)}, true},
	{rule{Forward, re(`(?:stuur|send)\s+(?:` + this + `(?:\s+` + note + `)?\s+)?(?:door\s+)?(?:terug|back)`)}, true},
	{rule{Forward, re(`app\s+` + this + `(?:\s+` + note + `)?` + soft + `\s+(?:naar|aan|to)\s+(?P<who>.+)`)}, true},

	{rule{Edit, re(`(?:wijzig|bewerk|verander|corrigeer|verbeter|edit|change|correct)\s+(?:(?:mijn|het|my|the)\s+)?(?:(?:laatste|vorige|last|previous)\s+)?(?:` + note + `|` + this + `)?(?:\s+(?:aan|bij|with)\s+(?P<who>.+?))?\s*(?:naar|in|to|into|:)\s*[:,]?\s*(?P<text>.+)`)}, false},
	{rule{Edit, re(`(?:wijzig|bewerk|verander|corrigeer|verbeter|edit|change|correct)\s+(?:(?:mijn|het|my|the)\s+)?(?:(?:laatste|vorige|last|previous)\s+)?(?:` + note + `|` + this + `)(?:\s+(?:aan|bij|with)\s+(?P<who>.+?))?`)}, false},
	{rule{Delete, re(`(?:verwijder|wis|delete|remove|trek|haal)\s+(?:(?:mijn|het|my|the)\s+)?(?:(?:laatste|vorige|last|previous)\s+)?(?:` + note + `|` + this + `)(?:\s+(?:aan|bij|to|with)\s+(?P<who>.+?))?(?:\s+(?:weg|terug|in))?`)}, false},

	{rule{Send, re(`(?:stuur|zend|send)\s+` + later + `\s+(?:(?:een|a)\s+)?(?:` + note + `\s+)?(?:naar|aan|to)\s+(?P<rest>.+)`)}, false},
	{rule{Send, re(`(?:stuur|zend|schrijf|typ|maak|send|write)(?:\s+(?:een|an?))?(?:\s+(?:nieuw|new|kort|short))?(?:\s+` + note + `)?` + soft + `\s+(?:naar|aan|voor|to)\s+(?P<rest>.+)`)}, false},
	{rule{Send, re(`(?:stuur|send|geef)\s+(?P<who>[^:]+?)\s+(?:een|an?)\s+` + note + `(?:[ ,:]+(?P<text>.+))?`)}, false},
	{rule{Send, re(`(?:laat|let)\s+(?P<who>.+?)\s+(?:even\s+)?(?:weten|know)[ ,:]+(?P<text>.+)`)}, false},
	{rule{Send, re(`(?:zeg|vertel|vraag|say|tell|ask)(?:\s+(?:even|eens|maar))?\s+(?:tegen|aan|to)\s+(?P<rest>.+)`)}, false},
	{rule{Send, re(`(?:vertel|tell|ask|text|message|app|whats ?app|sms|dm|bericht)\s+(?:naar\s+|aan\s+)?(?P<rest>.+)`)}, false},

	// Without "a message" in between: "stuur Jonas dat ik later kom". Without a name it is an answer.
	{rule{Reply, re(`(?:stuur|send|app|schrijf|write)(?:\s+(?:hem|haar|ze|hen|terug|him|her|them|back|maar|even))*\s+(?P<text>(?:dat|that)\s+.+)`)}, false},
	{rule{Send, re(`(?:stuur|send|schrijf|write)\s+(?P<rest>\S.*?\s(?:dat|that)\s+.+)`)}, false},

	{rule{Mute, re(`(?:demp|mute|zet)\s*(?:` + this + `(?:\s+(?:chat|gesprek))?|(?:de|the)\s+(?:chat|gesprek|groep|group))?(?:\s+(?:op\s+)?(?:stil|gedempt|dempen))?(?:\s+(?:voor|tot|for|until)?\s*(?P<when>.+))?`)}, false},

	{rule{Read, re(`(?:lees|read|open)(?:\s+(?:me|mij|eens|even))*(?:\s+(?:de|het|mijn|the|my))?(?:\s+(?:laatste|nieuwe|ongelezen|last|latest|new|unread))?(?:\s+\d+)?(?:\s+(?:berichten|gesprek|conversation|messages|` + note + `))?\s+(?:van|met|uit|in|from|with)\s+(?P<who>.+?)(?:\s+voor)?`)}, false},
	{rule{Read, re(`wat\s+(?:zei|zegt|schreef|schrijft|stuurde|stuurt|appte|appt|wil|wilde)\s+(?P<who>.+?)(?:\s+(?:net|zojuist|gisteren|vandaag|laatst|allemaal))?`)}, false},
	{rule{Read, re(`wat\s+heeft\s+(?P<who>.+?)\s+(?:gezegd|gestuurd|geschreven|geappt)`)}, false},
	{rule{Read, re(`what\s+(?:did|does)\s+(?P<who>.+?)\s+(?:say|write|send|want|text)`)}, false},
	{rule{Search, re(`(?:zoek|vind|search|find|look)(?:\s+(?:naar|op|for|up))?\s+(?P<text>.+)`)}, false},

	{rule{React, re(`(?:reageer|react|geef|give|stuur|send|doe|zet)` + soft + `\s+(?:(?:met|with|hem|haar|ze|him|her|them|er|een|an?)\s+)*(?P<emoji>.+)`)}, false},
	{rule{Reply, re(`(?:antwoord|beantwoord|reageer|reply|answer|respond|zeg|say|(?:app|stuur|schrijf|text|write)\s+(?:terug|back))(?:\s+(?:hem|haar|ze|hen|terug|him|her|them|back|maar|even|met|with|` + this + `\s+(?:met|with)))*(?:\s*[:,]\s*|\s+)?(?P<text>.*)`)}, false},
	{rule{Send, re(`(?:stuur|send)\s+(?P<rest>.+)`)}, false},
}

var (
	wake = regexp.MustCompile(`(?i)^\s*(?:(?:hé|he|hee|hey|hi|hoi|ok|oké|oke|okay)[ ,]+)?(?:a ?trium|att?rium|atrion|att?riom|att?reum|atriu|adrium|adrion|etrium|atrim|hatrium)\b[ ,.:!?-]*`)
	lead = regexp.MustCompile(`(?i)^(?:eh+m*|uh+m*|hm+|nou|please|alsjeblieft|kun je|kan je|kan jij|zou je|wil je|could you|can you|would you)\b[ ,]+`)
	tail = regexp.MustCompile(`(?i)[ ,]+(?:alsjeblieft|alstublieft|please)[.!?]*$`)
	that = regexp.MustCompile(`(?i)^(?:dat|that|saying)\s+`)
	with = regexp.MustCompile(`(?i)^(?:(?:met(?: de)? (?:tekst|vraag|opdracht|boodschap|inhoud)|with(?: the)? (?:text|question|message)|en (?:zeg|vraag|schrijf|vertel)(?: (?:hem|haar|ze|dat|erbij))?|and (?:say|ask|tell)(?: (?:him|her|them|that|it))?|om te|en|and|met|to|dat|that|saying|:)\b|:)[ ,:]*`)
)

// Called says whether the text starts with the name of Atrium, and gives what follows.
func Called(text string) (rest string, ok bool) {
	at := wake.FindStringIndex(text)
	if at == nil {
		return strings.TrimSpace(text), false
	}
	return strings.TrimSpace(text[at[1]:]), true
}

// tidy takes off what is not part of a command.
func tidy(text string) string {
	text, _ = Called(strings.Join(strings.Fields(text), " "))
	for range 4 {
		next := lead.ReplaceAllString(text, "")
		if next == text {
			break
		}
		text = next
	}
	return tail.ReplaceAllString(text, "")
}

// Parse finds out what someone wants, without a computer elsewhere: rules for Dutch and English.
func Parse(text string) Intent {
	text = tidy(text)
	f := fold(text)
	if f == "" {
		return Intent{}
	}
	if in, ok := parseFirst(text, f); ok {
		return in
	}
	for _, r := range closed {
		if r.re.MatchString(f) {
			in := Intent{Kind: r.kind}
			if r.kind == React {
				in.Emoji = "👍"
			}
			return in
		}
	}
	if in, ok := parseWindow(f); ok {
		return in
	}
	if in, ok := named(ahead, text); ok {
		return in
	}
	bare := strings.TrimRight(text, ".!? ")
	for _, r := range open {
		m := r.re.FindStringSubmatch(text)
		if m == nil {
			continue
		}
		in := Intent{Kind: r.kind, This: r.this}
		for i, name := range r.re.SubexpNames() {
			v := strings.TrimSpace(m[i])
			switch name {
			case "who":
				in.Who = strings.TrimRight(v, ".,!? ")
			case "text":
				in.Text = v
			case "when":
				in.When = strings.TrimRight(v, ".,!? ")
			case "rest":
				in.Rest = v
			case "emoji":
				e, ok := emojiOf(v)
				if !ok {
					in.Kind = Unknown
				}
				in.Emoji = e
			}
		}
		if ok := in.settle(bare); ok {
			return in
		}
	}
	in, _ := named(behind, text)
	return in
}

// settle finishes a match, or says that another rule should have it.
func (in *Intent) settle(bare string) bool {
	switch in.Kind {
	case Unknown:
		return false
	case Agent, AgentTo:
		in.Text = strings.TrimSpace(with.ReplaceAllString(in.Text, ""))
	case Send:
		in.Clause = that.MatchString(in.Text)
		in.Text = strings.TrimSpace(that.ReplaceAllString(in.Text, ""))
		if in.When != "" && !looksLikeTime(in.When) {
			return false
		}
	case Reply:
		// "Reageer met een hartje" is a reaction, "antwoord met ja" is not.
		in.Clause = that.MatchString(in.Text)
		in.Text = strings.TrimSpace(that.ReplaceAllString(in.Text, ""))
	case Forward:
		in.Who = strings.TrimSpace(in.Who)
		if fold(in.Who) == "" || sameOne.MatchString(fold(in.Who)) {
			in.Who = ""
		}
	case Remind, Mute:
		if in.When != "" && !looksLikeTime(in.When) {
			return false
		}
		if in.Kind == Mute && in.When == "" && !regexp.MustCompile(`(?i)demp|mute|stil`).MatchString(bare) {
			return false
		}
	case React:
		return in.Emoji != ""
	}
	return true
}

// sameOne is the person that something came from, without a name.
var sameOne = re(`(?:de |het |the )?(?:hem|haar|ze|hen|hun|him|her|them|terug|back|(?:desbetreffende|betreffende|deze|die|dezelfde|juiste|that|this|same|right) (?:persoon|person|chat|gesprek|one)|afzender|sender|persoon in kwestie)(?: (?:terug|back))?`)

// Free is text as it goes out: without the name of Atrium in front, starting with a capital.
func Free(text string) string {
	text, _ = Called(text)
	text = strings.TrimSpace(strings.Trim(strings.TrimSpace(text), `"“”`))
	r, size := utf8.DecodeRuneInString(text)
	if size == 0 || !unicode.IsLower(r) {
		return text
	}
	return string(unicode.ToUpper(r)) + text[size:]
}
