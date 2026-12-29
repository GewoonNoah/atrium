package handsfree

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const (
	defaultPort = 8765
	defaultPush = "https://ntfy.sh"
)

// Config is what the person chose. Everything that leaves this computer is off until they turn it on.
type Config struct {
	// Lang is empty to follow the language of the app.
	Lang Lang `json:"lang"`
	// Confirm reads a message back and waits for a yes before it goes out.
	Confirm bool `json:"confirm"`
	// Messages says new messages out loud while hands-free is on.
	Messages bool `json:"messages"`
	// AI asks the AI service of the person what they mean when the rules do not know, and turns
	// voice messages into text to read them.
	AI bool `json:"ai"`
	// Names gives the names of contacts to the AI service with what was said, so it hears them right.
	Names bool `json:"names"`

	// Agents lets a spoken command start work in T3 Code. Project is where, when none is named.
	Agents  bool   `json:"agents"`
	Project string `json:"project"`

	// Phone serves the hands-free page and the address for Siri on Port of this computer only.
	// Address is where a tunnel of the person makes that reachable.
	Phone   bool   `json:"phone"`
	Port    int    `json:"port"`
	Address string `json:"address"`

	// Push sends a notification through ntfy when an agent is done, and for messages if wanted.
	// PushText puts the text in it, which the server then can read.
	Push         bool   `json:"push"`
	PushServer   string `json:"push_server"`
	PushTopic    string `json:"push_topic"`
	PushMessages bool   `json:"push_messages"`
	PushText     bool   `json:"push_text"`
}

// Patch is a change of some settings.
type Patch struct {
	Lang         *Lang   `json:"lang"`
	AppLang      *Lang   `json:"app_lang"`
	Confirm      *bool   `json:"confirm"`
	Messages     *bool   `json:"messages"`
	AI           *bool   `json:"ai"`
	Names        *bool   `json:"names"`
	Agents       *bool   `json:"agents"`
	Project      *string `json:"project"`
	Phone        *bool   `json:"phone"`
	Port         *int    `json:"port"`
	Address      *string `json:"address"`
	Push         *bool   `json:"push"`
	PushServer   *string `json:"push_server"`
	PushTopic    *string `json:"push_topic"`
	PushMessages *bool   `json:"push_messages"`
	PushText     *bool   `json:"push_text"`
	// Zone and Models: see Turn.
	Zone string `json:"zone"`
	Models
}

// saved is the file: the settings and the key of the phone.
type saved struct {
	Config
	Key string `json:"key"`
	// AppLang is the language of the app.
	AppLang Lang `json:"app_lang"`
	// Models and Zone are for the cloud, see Turn.
	Models
	Zone string `json:"zone,omitempty"`
}

// Models are the models of the AI service that the person chose.
type Models struct {
	AIModel         string `json:"ai_model,omitempty"`
	TranscribeModel string `json:"transcribe_model,omitempty"`
}

func defaults() saved {
	return saved{
		Config: Config{Confirm: true, Messages: true, Port: defaultPort, PushServer: defaultPush, PushTopic: newTopic()},
		Key:    newKey(), AppLang: English,
	}
}

func random(n int) []byte {
	b := make([]byte, n)
	_, _ = rand.Read(b) // never fails
	return b
}

func newKey() string   { return base64.RawURLEncoding.EncodeToString(random(24)) }
func newTopic() string { return "atrium-" + hex.EncodeToString(random(16)) }

// load reads the settings, or gives the first ones.
func load(raw []byte, err error) (saved, error) {
	s := defaults()
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return s, err
	}
	if err = json.Unmarshal(raw, &s); err != nil || len(s.Key) < 24 || s.Port == 0 {
		return defaults(), nil // damaged: start again, with everything off
	}
	return s, nil
}

// writeJSON replaces a file in one go, readable by this user only.
func writeJSON(file string, v any) error {
	raw, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	if err = os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
		return err
	}
	if err = os.WriteFile(file+".new", raw, 0o600); err != nil {
		return err
	}
	return os.Rename(file+".new", file)
}

var topicShape = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// apply checks a change and makes it. The error is for the person.
func (c Config) apply(p Patch) (Config, error) {
	set := func(to *bool, v *bool) {
		if v != nil {
			*to = *v
		}
	}
	set(&c.Confirm, p.Confirm)
	set(&c.Messages, p.Messages)
	set(&c.AI, p.AI)
	set(&c.Names, p.Names)
	set(&c.Agents, p.Agents)
	set(&c.Phone, p.Phone)
	set(&c.Push, p.Push)
	set(&c.PushMessages, p.PushMessages)
	set(&c.PushText, p.PushText)
	if p.Lang != nil {
		if *p.Lang != "" && *p.Lang != Dutch && *p.Lang != English {
			return c, errors.New("The language is nl or en")
		}
		c.Lang = *p.Lang
	}
	if p.Project != nil {
		if *p.Project != "" && !idShape.MatchString(*p.Project) {
			return c, errors.New("There is no such project")
		}
		c.Project = *p.Project
	}
	if p.Port != nil {
		if *p.Port < 1024 || *p.Port > 65535 {
			return c, errors.New("Choose a port from 1024 to 65535")
		}
		c.Port = *p.Port
	}
	if p.Address != nil {
		a, err := webAddress(*p.Address, true)
		if err != nil {
			return c, err
		}
		c.Address = a
	}
	if p.PushServer != nil {
		a, err := webAddress(*p.PushServer, false)
		if err != nil {
			return c, err
		}
		if a == "" {
			a = defaultPush
		}
		c.PushServer = a
	}
	if p.PushTopic != nil {
		topic := strings.TrimSpace(*p.PushTopic)
		if topic == "" {
			topic = newTopic()
		}
		if !topicShape.MatchString(topic) {
			return c, errors.New("A topic has letters, digits, - and _, at most 64")
		}
		c.PushTopic = topic
	}
	return c, nil
}

// webAddress is an address without a path at the end. Only this computer may do without https.
func webAddress(s string, own bool) (string, error) {
	s = strings.TrimRight(strings.TrimSpace(s), "/")
	if s == "" {
		return "", nil
	}
	if !strings.Contains(s, "://") {
		s = "https://" + s
	}
	u, err := url.Parse(s)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", errors.New("That is not a web address")
	}
	local := u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1"
	if u.Scheme != "https" && !(u.Scheme == "http" && local) {
		return "", errors.New("Use an address that starts with https://")
	}
	if own && u.Path != "" {
		return "", errors.New("Use the address without anything after the name")
	}
	return s, nil
}
