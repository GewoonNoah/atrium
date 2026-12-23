package handsfree

import (
	"slices"
	"testing"
)

func TestParseControl(t *testing.T) {
	for said, want := range map[string]Intent{
		"Markeer alles als gelezen":                 {Kind: ReadAll},
		"mark all messages as read":                 {Kind: ReadAll},
		"markeer dit als gelezen":                   {Kind: MarkRead},
		"markeer het gesprek met Sanne als gelezen": {Kind: MarkRead, Who: "Sanne", Loose: true},
		"markeer als ongelezen":                     {Kind: MarkUnread},
		"zet Sanne op ongelezen.":                   {Kind: MarkUnread, Who: "Sanne", Loose: true},
		"archiveer het gesprek met Tom Bakker":      {Kind: Archive, Who: "Tom Bakker", Loose: true},
		"archiveer Tom":                             {Kind: Archive, Who: "Tom", Loose: true},
		"haal Tom uit het archief":                  {Kind: Unarchive, Who: "Tom", Loose: true},
		"haal dit gesprek uit het archief":          {Kind: Unarchive},
		"zet Familie vast":                          {Kind: Pin, Who: "Familie", Loose: true},
		"maak Familie los":                          {Kind: Unpin, Who: "Familie", Loose: true},
		"unpin this":                                {Kind: Unpin},
		"demp Familie een uur":                      {Kind: Mute, Who: "Familie", When: "een uur", Loose: true},
		"demp de groep Familie tot morgen":          {Kind: Mute, Who: "Familie", When: "tot morgen", Loose: true},
		"demp dit gesprek":                          {Kind: Mute},
		"mute Tom Bakker":                           {Kind: Mute, Who: "Tom Bakker", Loose: true},
		"zet het geluid van Familie weer aan":       {Kind: Unmute, Who: "Familie", Loose: true},
		"blokkeer Tom":                              {Kind: Block, Who: "Tom", Loose: true},
		"open het gesprek met Sanne":                {Kind: Show, Who: "Sanne", Loose: true},
		"open dit gesprek":                          {Kind: Show},
		"laat dit zien":                             {Kind: Show},
		"laat Sanne zien":                           {Kind: Show, Who: "Sanne", Loose: true},
		"lees Sanne voor":                           {Kind: Read, Who: "Sanne", Loose: true},
		"van wie heb ik berichten?":                 {Kind: Overview},
		"Geef een overzicht":                        {Kind: Overview},
		"maak dat ongedaan":                         {Kind: Undo},
		"undo":                                      {Kind: Undo},
		"bewaar dit bericht":                        {Kind: Bookmark},
		"wat zijn mijn herinneringen?":              {Kind: Reminders},
		"verwijder de herinnering voor Sanne":       {Kind: Unremind, Who: "Sanne"},
		"annuleer mijn herinnering":                 {Kind: Unremind},
		"welke berichten staan klaar?":              {Kind: Planned},
		"annuleer het geplande bericht aan Emma":    {Kind: Unplan, Who: "Emma"},
		"zet label werk op dit gesprek":             {Kind: Label, Text: "werk"},
		"geef Sanne het label Familie":              {Kind: Label, Who: "Sanne", Text: "Familie"},
		"haal het label werk van Sanne af":          {Kind: Unlabel, Who: "Sanne", Text: "werk"},
		"lees mijn mail":                            {Kind: Mail},
		"heb ik nieuwe mail?":                       {Kind: Mail},
		"any new emails":                            {Kind: Mail},
		"check my email":                            {Kind: Mail},
		"zoek de mail van Noor":                     {Kind: MailSearch, Text: "Noor"},
		"stuur een mail naar Noor dat ik later kom": {Kind: MailTo, Rest: "Noor dat ik later kom"},
		"mail Noor dat het goed is":                 {Kind: MailTo, Rest: "Noor dat het goed is"},
		"stuur Noor een mail":                       {Kind: MailTo, Who: "Noor"},
		"verwijder deze mail":                       {Kind: Delete, This: true},
		"verwijder dit":                             {Kind: Delete, This: true},
		"verwijder mijn laatste bericht":            {Kind: Delete},
		"open instellingen":                         {Kind: App, Text: "settings"},
		"ga naar de instellingen voor meldingen":    {Kind: App, Text: "settings-notifications"},
		"open mijn mail":                            {Kind: App, Text: "go-mail"},
		"Zet donkere modus aan.":                    {Kind: App, Text: "dark"},
		"donker thema":                              {Kind: App, Text: "dark"},
		"zet donkere modus uit":                     {Kind: App, Text: "light"},
		"turn on dark mode":                         {Kind: App, Text: "dark"},
		"maak de tekst groter":                      {Kind: App, Text: "text-bigger"},
		"pauzeer meldingen voor een uur":            {Kind: App, Text: "quiet-1h"},
		"zet meldingen uit":                         {Kind: App, Text: "quiet-on"},
		"zet de meldingen weer aan":                 {Kind: App, Text: "quiet-off"},
		"toon ongelezen gesprekken":                 {Kind: App, Text: "show-unread"},
		"toon alle gesprekken":                      {Kind: App, Text: "inbox"},
		"open het archief":                          {Kind: App, Text: "show-archived"},
		"volgende gesprek":                          {Kind: App, Text: "next-chat"},
		"ga terug":                                  {Kind: App, Text: "back"},
		"scroll naar beneden":                       {Kind: App, Text: "scroll-down"},
		"praat wat sneller":                         {Kind: App, Text: "faster"},
		"sluit dit":                                 {Kind: App, Text: "close"},
		"zet handsfree uit":                         {Kind: App, Text: "hands-off"},
		"archiveer alle gelezen gesprekken":         {Kind: App, Text: "archive-read"},
		// These stay what they were.
		"antwoord open de mail maar":    {Kind: Reply, Text: "open de mail maar"},
		"stuur Jonas dat de mail er is": {Kind: Send, Rest: "Jonas dat de mail er is"},
		"open een agent in project web": {Kind: Agent, Text: "in project web"},
		"laat Lisa weten dat het lukt":  {Kind: Send, Who: "Lisa", Text: "het lukt", Clause: true},
		"zet een vuurtje":               {Kind: React, Emoji: "🔥"},
		"toon ongelezen berichten":      {Kind: App, Text: "show-unread"},
		"ongelezen berichten":           {Kind: News},
		"volgende":                      {Kind: Next},
	} {
		if got := Parse(said); got != want {
			t.Errorf("%q:\n got %+v\nwant %+v", said, got, want)
		}
	}
}

func TestSeveral(t *testing.T) {
	for said, want := range map[string][]Kind{
		"archiveer dit en volgende":                {Archive, Next},
		"reageer met een duimpje en archiveer dit": {React, Archive},
		"archiveer Tom, demp Sanne en stop":        {Archive, Mute, Stop},
		"mark as read and then next":               {MarkRead, Next},
		"antwoord ja en archiveer dit":             nil,
		"archiveer eten en drinken":                nil,
		"stuur dit naar Tom en stop":               nil,
	} {
		var got []Kind
		for _, in := range several(said) {
			got = append(got, in.Kind)
		}
		if !slices.Equal(got, want) {
			t.Errorf("%q gives %q, want %q", said, got, want)
		}
	}
}
