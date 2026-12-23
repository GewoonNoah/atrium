package handsfree

import (
	"testing"
	"time"
)

func TestParse(t *testing.T) {
	for said, want := range map[string]Intent{
		"Hé Atrium, wat heb ik gemist?":         {Kind: News},
		"Adrium, wat heb ik gemist?":            {Kind: News},
		"nieuwe berichten":                      {Kind: News},
		"Lees mijn berichten voor.":             {Kind: News},
		"What did I miss?":                      {Kind: News},
		"Ja.":                                   {Kind: Yes},
		"ja, stuur maar":                        {Kind: Yes},
		"Ja verstuur":                           {Kind: Yes},
		"doe maar":                              {Kind: Yes},
		"Yes, send it":                          {Kind: Yes},
		"nee":                                   {Kind: No},
		"nej":                                   {Kind: No},
		"Ya.":                                   {Kind: Yes},
		"laat maar":                             {Kind: No},
		"Nee, laat maar.":                       {Kind: No},
		"stop":                                  {Kind: Stop},
		"dat was het":                           {Kind: Stop},
		"volgende":                              {Kind: Next},
		"herhaal dat":                           {Kind: Repeat},
		"lees alles":                            {Kind: More},
		"lees de rest voor":                     {Kind: More},
		"wat kan ik zeggen?":                    {Kind: Help},
		"markeer als gelezen":                   {Kind: MarkRead},
		"archiveer dit gesprek":                 {Kind: Archive},
		"Stuur dit naar T3 Code":                {Kind: Agent, This: true},
		"stuur dit naar t3code":                 {Kind: Agent, This: true},
		"Stuur dit appje door naar T drie code": {Kind: Agent, This: true},
		"stuur deze naar tee 3 en vraag of hij de bug oplost":               {Kind: Agent, This: true, Text: "of hij de bug oplost"},
		"Stuur dit naar T3 Code in project Atrium met de vraag: los dit op": {Kind: Agent, This: true, Text: "in project Atrium met de vraag: los dit op"},
		"send this to T3 Code and ask to fix it":                            {Kind: Agent, This: true, Text: "to fix it"},
		"start een nieuwe agent in atrium om de tests te draaien":           {Kind: Agent, Text: "in atrium om de tests te draaien"},
		"Start een agent die de readme bijwerkt":                            {Kind: Agent, Text: "die de readme bijwerkt"},
		"vraag T3 Code om de build te fixen":                                {Kind: Agent, Text: "om de build te fixen"},
		"Laat een agent de tests draaien":                                   {Kind: Agent, Text: "de tests draaien"},
		"antwoord T3 Code dat het mag":                                      {Kind: AgentTo, Text: "het mag"},
		"zeg tegen de agent maak ook een test":                              {Kind: AgentTo, Text: "maak ook een test"},
		"hoe staat het met T3 Code?":                                        {Kind: Agents},
		"Is de agent al klaar?":                                             {Kind: Agents},
		"wat zei T3 Code?":                                                  {Kind: Result},
		"lees het antwoord van de agent voor":                               {Kind: Result},
		"stuur dit naar Jan":                                                {Kind: Forward, This: true, Who: "Jan"},
		"Stuur het antwoord naar de desbetreffende persoon":                 {Kind: Forward, This: true},
		"stuur dit terug":                                                   {Kind: Forward, This: true},
		"stuur dit naar hem":                                                {Kind: Forward, This: true},
		"send this back to her":                                             {Kind: Forward, This: true},
		"Antwoord: ik kom er zo aan!":                                       {Kind: Reply, Text: "ik kom er zo aan!"},
		"antwoord":                                                          {Kind: Reply},
		"zeg terug dat ik later ben":                                        {Kind: Reply, Text: "ik later ben", Clause: true},
		"reageer met een duimpje":                                           {Kind: React, Emoji: "👍"},
		"geef een hartje":                                                   {Kind: React, Emoji: "❤️"},
		"reageer met is goed, tot zo":                                       {Kind: Reply, Text: "is goed, tot zo"},
		"Stuur een appje naar Jan dat ik later ben":                         {Kind: Send, Rest: "Jan dat ik later ben"},
		"stuur Jonas dat ik later kom":                                      {Kind: Send, Rest: "Jonas dat ik later kom"},
		"stuur Jonas ik kom eraan":                                          {Kind: Send, Rest: "Jonas ik kom eraan"},
		"send Jonas that I am late":                                         {Kind: Send, Rest: "Jonas that I am late"},
		"stuur dat ik later kom":                                            {Kind: Reply, Text: "ik later kom", Clause: true},
		"stuur hem dat het goed is":                                         {Kind: Reply, Text: "het goed is", Clause: true},
		"stuur een hartje":                                                  {Kind: React, Emoji: "❤️"},
		"Stuur Sanne een berichtje: ben er bijna":                           {Kind: Send, Who: "Sanne", Text: "ben er bijna"},
		"zeg tegen Tom Bakker dat het doorgaat":                             {Kind: Send, Rest: "Tom Bakker dat het doorgaat"},
		"laat Lisa weten dat de trein vertraagd is":                         {Kind: Send, Who: "Lisa", Text: "de trein vertraagd is", Clause: true},
		"app Sanne hoe laat eten we?":                                       {Kind: Send, Rest: "Sanne hoe laat eten we?"},
		"Stuur morgen om 9 uur een appje naar Jan: gefeliciteerd!":          {Kind: Send, When: "morgen om 9 uur", Rest: "Jan: gefeliciteerd!"},
		"tell Tom that I am late":                                           {Kind: Send, Rest: "Tom that I am late"},
		"Verander mijn laatste bericht naar ik ga naar huis":                {Kind: Edit, Text: "ik ga naar huis"},
		"wijzig mijn laatste bericht aan Sanne in tot morgen":               {Kind: Edit, Who: "Sanne", Text: "tot morgen"},
		"verwijder mijn laatste bericht":                                    {Kind: Delete},
		"verwijder het laatste bericht aan Tom":                             {Kind: Delete, Who: "Tom"},
		"herinner me hieraan over een uur":                                  {Kind: Remind, When: "over een uur"},
		"remind me tomorrow":                                                {Kind: Remind, When: "tomorrow"},
		"lees de berichten van Sanne":                                       {Kind: Read, Who: "Sanne"},
		"Wat zei Tom?":                                                      {Kind: Read, Who: "Tom"},
		"what did Sanne say?":                                               {Kind: Read, Who: "Sanne"},
		"zoek naar koffie":                                                  {Kind: Search, Text: "koffie"},
		"demp dit gesprek":                                                  {Kind: Mute},
		"mooi weer vandaag":                                                 {},
		"":                                                                  {},
	} {
		if got := Parse(said); got != want {
			t.Errorf("%q:\n got %+v\nwant %+v", said, got, want)
		}
	}
}

func TestParseWhen(t *testing.T) {
	now := time.Date(2026, 12, 22, 15, 10, 0, 0, time.Local) // a Tuesday
	for said, want := range map[string]string{
		"over een half uur":     "22 15:40",
		"over een uur":          "22 16:10",
		"over 20 minuten":       "22 15:30",
		"in two hours":          "22 17:10",
		"om vijf uur":           "22 17:00",
		"om half acht":          "22 19:30",
		"om kwart voor zes":     "22 17:45",
		"om 17:30":              "22 17:30",
		"om 9 uur":              "22 21:00",
		"vanavond":              "22 19:00",
		"vanavond om acht uur":  "22 20:00",
		"morgen":                "23 09:00",
		"morgenmiddag":          "23 14:00",
		"morgen om half negen":  "23 08:30",
		"overmorgen om 10 uur":  "24 10:00",
		"vrijdag om 9 uur":      "25 09:00",
		"tomorrow at 3 pm":      "23 15:00",
		"dinsdag":               "29 09:00",
		"over een week":         "29 15:10",
		"tonight":               "22 19:00",
		"voor een uur":          "22 16:10",
		"vandaag om 18.15":      "22 18:15",
		"tomorrow evening":      "23 19:00",
		"morgenochtend om acht": "23 08:00",
	} {
		got, ok := ParseWhen(said, now)
		if !ok || got.Format("2 15:04") != want {
			t.Errorf("%q: got %s %v, want %s", said, got.Format("2 15:04"), ok, want)
		}
	}
	for _, said := range []string{"", "jan", "de bakker", "3", "vandaag om 9 uur"} {
		if got, ok := ParseWhen(said, now); ok {
			t.Errorf("%q must not be a time, got %s", said, got)
		}
	}
}
