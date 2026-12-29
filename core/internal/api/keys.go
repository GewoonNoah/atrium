package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	gosync "sync"
	"time"

	"github.com/IAMichan/atrium/core/internal/mail"
	"github.com/IAMichan/atrium/core/internal/store"
)

// An always-on Atrium, such as the one in the cloud, keeps the keys for GIFs and the AI service of
// the person, so they work on every device. It also does what needs them: a key goes in and never
// comes out again. On a computer the desktop app does this itself (app/src/main/secrets.ts).

const (
	keyGiphy = "giphy"
	keyAI    = "ai"

	maxKey         = 4096
	maxAPIAnswer   = 4 << 20
	maxGifPreview  = 700 << 10
	maxGif         = 15 << 20
	maxVoice       = 25 << 20
	maxSaid        = 8 << 20
	maxChatText    = 400_000
	maxChatParts   = 200
	gifsAtOnce     = 12
	gifWait        = 20 * time.Second
	chatWait       = 90 * time.Second
	transcribeWait = 3 * time.Minute
	hearWait       = 20 * time.Second
)

// keyRoutes are open on an always-on Atrium only, for a browser and for the app that shows its chats.
var keyRoutes = map[string]bool{
	"GET /v1/keys":           true,
	"PUT /v1/keys/{name}":    true,
	"GET /v1/gifs":           true,
	"GET /v1/gifs/{id}":      true,
	"GET /v1/gif-preview":    true,
	"POST /v1/ai/chat":       true,
	"POST /v1/ai/transcribe": true,
	"POST /v1/ai/hear":       true,
}

// outside is how the services are reached. Tests put a server of their own in its place.
type outside struct {
	client *http.Client
	giphy  string
	safe   func(*url.URL) error
}

func theInternet() outside {
	// The address of an AI service is typed by a person, and the cloud has others in its network.
	client := mail.PublicClient()
	if t, ok := client.Transport.(*http.Transport); ok {
		// The previews of GIFs come many at a time from one server. A new connection for each took
		// longer than the picture.
		t.DisableKeepAlives, t.MaxIdleConnsPerHost, t.IdleConnTimeout = false, gifsAtOnce, 30*time.Second
	}
	return outside{client: client, giphy: "https://api.giphy.com/v1/gifs", safe: mail.PublicAddress}
}

type storedKey struct {
	Value string `json:"value"`
	// URL is the address of the AI service. The key only goes there.
	URL string `json:"url,omitempty"`
}

func (s *Server) keyRoutes(all func(string, handlerFunc)) {
	// They exist on a computer too, so that it knows what to pass on to the Atrium it follows.
	route := func(pattern string, fn handlerFunc) {
		all(pattern, func(w http.ResponseWriter, r *http.Request) (any, error) {
			if !s.AlwaysOn {
				return nil, store.ErrNotFound
			}
			return fn(w, r)
		})
	}
	route("GET /v1/keys", func(_ http.ResponseWriter, r *http.Request) (any, error) { return s.keys(r.Context()) })
	route("PUT /v1/keys/{name}", s.putKey)
	route("GET /v1/gifs", s.searchGifs)
	route("GET /v1/gifs/{id}", s.gif)
	route("GET /v1/gif-preview", s.oneGifPreview)
	route("POST /v1/ai/chat", s.aiChat)
	route("POST /v1/ai/transcribe", s.aiTranscribe)
	route("POST /v1/ai/hear", s.aiHear)
}

func (s *Server) key(ctx context.Context, name string) (k storedKey, err error) {
	raw, err := s.Store.CoreState(ctx, "key:"+name)
	if err != nil || raw == "" {
		return k, err
	}
	return k, json.Unmarshal([]byte(raw), &k)
}

func (s *Server) keys(ctx context.Context) (any, error) {
	giphy, err := s.key(ctx, keyGiphy)
	if err != nil {
		return nil, err
	}
	ai, err := s.key(ctx, keyAI)
	return map[string]any{"giphy": giphy.Value != "", "ai": ai.Value != "", "ai_url": ai.URL}, err
}

// putKey stores a key; an empty one removes it. Without a value it changes the address of the AI
// service, which has to stay with the same one: a key is only sent where it was saved for.
func (s *Server) putKey(w http.ResponseWriter, r *http.Request) (any, error) {
	name := r.PathValue("name")
	if name != keyGiphy && name != keyAI {
		return nil, store.ErrNotFound
	}
	var in struct {
		Value *string `json:"value"`
		URL   string  `json:"url"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	k, err := s.key(r.Context(), name)
	if err != nil {
		return nil, err
	}
	if in.Value != nil && strings.TrimSpace(*in.Value) == "" {
		if err = s.Store.SetCoreState(r.Context(), "key:"+name, ""); err != nil {
			return nil, err
		}
		return s.keys(r.Context())
	}
	if name == keyAI {
		address, err := s.aiAddress(in.URL)
		if err != nil {
			return nil, err
		}
		if in.Value == nil && (k.Value == "" || !sameOrigin(k.URL, address)) {
			return nil, badRequest("This key was saved for another address. Save the key again for the address you use now.")
		}
		k.URL = address
	} else if in.Value == nil {
		return nil, badRequest("Paste your key")
	}
	if in.Value != nil {
		k.Value = strings.TrimSpace(*in.Value)
		if len(k.Value) > maxKey || strings.ContainsFunc(k.Value, func(c rune) bool { return c <= ' ' || c > '~' }) {
			return nil, badRequest("That key looks wrong. Paste it again without spaces or line breaks.")
		}
	}
	raw, err := json.Marshal(k)
	if err != nil {
		return nil, err
	}
	if err = s.Store.SetCoreState(r.Context(), "key:"+name, string(raw)); err != nil {
		return nil, err
	}
	return s.keys(r.Context())
}

func (s *Server) aiAddress(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || len(raw) > 2000 || u.RawQuery != "" || u.Fragment != "" || s.outside.safe(u) != nil {
		return "", badRequest("In the cloud the AI service needs an https:// address on the internet.")
	}
	return strings.TrimRight(u.String(), "/"), nil
}

func sameOrigin(a, b string) bool {
	x, errX := url.Parse(a)
	y, errY := url.Parse(b)
	return errX == nil && errY == nil && x.Scheme == y.Scheme && strings.EqualFold(x.Host, y.Host)
}

var (
	errTooMuch = errors.New("the answer is too large")
	// The errors of a request have the address in them, and that of GIPHY has the key.
	errNoAnswer = errors.New("no answer")
	errSlow     = errors.New("took too long")
)

func (s *Server) fetch(req *http.Request, limit int64) (status int, typ string, body []byte, err error) {
	res, err := s.outside.client.Do(req) // #nosec G704 -- only public addresses, see theInternet
	if err != nil {
		if req.Context().Err() != nil {
			return 0, "", nil, errSlow
		}
		return 0, "", nil, errNoAnswer
	}
	defer func() { _ = res.Body.Close() }()
	body, err = io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil {
		return 0, "", nil, errNoAnswer
	}
	if int64(len(body)) > limit {
		return 0, "", nil, errTooMuch
	}
	typ, _, _ = mime.ParseMediaType(res.Header.Get("Content-Type"))
	return res.StatusCode, typ, body, nil
}

// failed is a sentence for the person about a service that did not do it.
func failed(msg string) error { return &apiError{http.StatusUnprocessableEntity, "failed", msg} }

// --- GIFs --------------------------------------------------------------------

var (
	gifID    = regexp.MustCompile(`^[A-Za-z0-9]{3,40}$`)
	gifHosts = regexp.MustCompile(`^(media\d{0,2}|i)\.giphy\.com$`)
)

type rendition struct {
	URL     string `json:"url"`
	WebP    string `json:"webp"`
	Width   string `json:"width"`
	Height  string `json:"height"`
	Size    string `json:"size"`
	MP4     string `json:"mp4"`
	MP4Size string `json:"mp4_size"`
}

type giphyItem struct {
	ID     string               `json:"id"`
	Title  string               `json:"title"`
	Images map[string]rendition `json:"images"`
}

func (i giphyItem) first(names ...string) rendition {
	for _, n := range names {
		if v := i.Images[n]; v.URL != "" {
			return v
		}
	}
	return rendition{}
}

// toSend is the address of the version to send: as an MP4 for networks that show a GIF as a video
// that loops. The original can be huge: a smaller version then.
func (i giphyItem) toSend(video bool) string {
	first := ""
	for _, n := range []string{"original", "downsized_large", "downsized", "fixed_height"} {
		address, size := i.Images[n].URL, i.Images[n].Size
		if video {
			address, size = i.Images[n].MP4, i.Images[n].MP4Size
		}
		if address == "" {
			continue
		}
		if bytes, _ := strconv.Atoi(size); bytes <= maxGif {
			return address
		}
		if first == "" {
			first = address
		}
	}
	return first
}

type gifPreview struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	// Preview is empty when it was left for later: From is its address then, for oneGifPreview.
	Preview string `json:"preview"`
	From    string `json:"from,omitempty"`
	Width   int    `json:"width"`
	Height  int    `json:"height"`
}

func (s *Server) askGiphy(ctx context.Context, path string, params url.Values, out any) error {
	k, err := s.key(ctx, keyGiphy)
	if err != nil {
		return err
	}
	if k.Value == "" {
		return badRequest("Add your GIPHY key in Settings to search GIFs.")
	}
	params.Set("api_key", k.Value)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.outside.giphy+path+"?"+params.Encode(), nil)
	if err != nil {
		return errNoAnswer
	}
	status, _, raw, err := s.fetch(req, maxAPIAnswer)
	switch {
	case err != nil:
		return failed("Could not reach GIPHY. Check your connection and try again.")
	case status == http.StatusUnauthorized, status == http.StatusForbidden:
		return failed("GIPHY did not accept your key. Check it in Settings.")
	case status == http.StatusTooManyRequests:
		return failed("GIPHY says you searched too much. Try again later.")
	case status == http.StatusNotFound:
		return failed("That GIF is no longer available.")
	case status != http.StatusOK:
		return failed("GIPHY has a problem right now. Try again in a moment.")
	case json.Unmarshal(raw, out) != nil:
		return failed("GIPHY sent an answer Atrium cannot read.")
	}
	return nil
}

func isGifAddress(address string) bool {
	u, err := url.Parse(address)
	return err == nil && u.Scheme == "https" && u.User == nil && gifHosts.MatchString(u.Host)
}

func (s *Server) gifFile(ctx context.Context, address string, limit int64) (typ string, data []byte, err error) {
	if !isGifAddress(address) {
		return "", nil, errNoAnswer
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return "", nil, errNoAnswer
	}
	status, typ, data, err := s.fetch(req, limit)
	if err == nil && (status != http.StatusOK || !strings.HasPrefix(typ, "image/") && !strings.HasPrefix(typ, "video/")) {
		err = errNoAnswer
	}
	return typ, data, err
}

// searchGifs gives the GIFs with their previews, or with previews=later only where those are: then
// the first ones show while the others are still on their way.
func (s *Server) searchGifs(_ http.ResponseWriter, r *http.Request) (any, error) {
	ctx, cancel := context.WithTimeout(r.Context(), gifWait)
	defer cancel()
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(query) > 800 {
		return nil, badRequest("That search is too long.")
	}
	path, params := "/trending", url.Values{"limit": {"24"}, "rating": {"pg-13"}, "bundle": {"messaging_non_clips"}}
	if query != "" {
		path = "/search"
		params.Set("q", query)
	}
	var found struct {
		Data []giphyItem `json:"data"`
	}
	if err := s.askGiphy(ctx, path, params, &found); err != nil {
		return nil, err
	}
	previews := []*gifPreview{}
	for _, item := range found.Data[:min(len(found.Data), 24)] {
		if p := item.preview(); p != nil {
			previews = append(previews, p)
		}
	}
	if r.URL.Query().Get("previews") == "later" {
		return previews, nil
	}
	places := make(chan struct{}, gifsAtOnce)
	var all gosync.WaitGroup
	for _, p := range previews {
		all.Go(func() {
			places <- struct{}{}
			defer func() { <-places }()
			p.Preview, _ = s.gifPreview(ctx, p.From)
			p.From = ""
		})
	}
	all.Wait()
	out := []*gifPreview{}
	for _, p := range previews {
		if p.Preview != "" { // one broken preview must not hide the others
			out = append(out, p)
		}
	}
	return out, nil
}

// preview says where the preview is. As WebP it is several times smaller than as a GIF.
func (i giphyItem) preview() *gifPreview {
	image := i.first("fixed_width_downsampled", "fixed_width_small")
	width, _ := strconv.Atoi(image.Width)
	height, _ := strconv.Atoi(image.Height)
	if !gifID.MatchString(i.ID) || width <= 0 || height <= 0 || width >= 5000 || height >= 5000 {
		return nil
	}
	from := image.WebP
	if !isGifAddress(from) {
		from = image.URL
	}
	if !isGifAddress(from) {
		return nil
	}
	title := []rune(i.Title)
	return &gifPreview{ID: i.ID, Title: string(title[:min(len(title), 200)]), From: from, Width: width, Height: height}
}

func (s *Server) gifPreview(ctx context.Context, from string) (string, error) {
	typ, data, err := s.gifFile(ctx, from, maxGifPreview)
	if err != nil || !strings.HasPrefix(typ, "image/") {
		return "", failed("That GIF is no longer available.")
	}
	return "data:" + typ + ";base64," + base64.StdEncoding.EncodeToString(data), nil
}

func (s *Server) oneGifPreview(_ http.ResponseWriter, r *http.Request) (any, error) {
	from := r.URL.Query().Get("from")
	if !isGifAddress(from) {
		return nil, badRequest("That GIF is not valid.")
	}
	ctx, cancel := context.WithTimeout(r.Context(), gifWait)
	defer cancel()
	preview, err := s.gifPreview(ctx, from)
	if err != nil {
		return nil, err
	}
	return map[string]string{"preview": preview}, nil
}

func (s *Server) gif(_ http.ResponseWriter, r *http.Request) (any, error) {
	id := r.PathValue("id")
	if !gifID.MatchString(id) {
		return nil, badRequest("That GIF is not valid.")
	}
	ctx, cancel := context.WithTimeout(r.Context(), time.Minute)
	defer cancel()
	var found struct {
		Data giphyItem `json:"data"`
	}
	if err := s.askGiphy(ctx, "/"+id, url.Values{}, &found); err != nil {
		return nil, err
	}
	address := ""
	if r.URL.Query().Get("video") == "true" {
		address = found.Data.toSend(true)
	}
	if address == "" {
		address = found.Data.toSend(false)
	}
	_, data, err := s.gifFile(ctx, address, maxGif)
	switch {
	case errors.Is(err, errTooMuch):
		return nil, failed("That GIF is too large to send.")
	case err != nil:
		return nil, failed("That GIF is no longer available.")
	}
	return map[string]string{"data": base64.StdEncoding.EncodeToString(data)}, nil
}

// --- AI service ---------------------------------------------------------------

type said struct {
	Text string `json:"text"`
}

func (s *Server) aiChat(w http.ResponseWriter, r *http.Request) (any, error) {
	type part struct {
		Role    string `json:"role"`
		Content string `json:"content"`
	}
	var in struct {
		Model    string `json:"model"`
		Messages []part `json:"messages"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxAPIAnswer) // the text can be more than decode takes
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		return nil, badRequest("Invalid JSON body")
	}
	size := 0
	for _, m := range in.Messages {
		if m.Role != "system" && m.Role != "user" && m.Role != "assistant" {
			return nil, badRequest("Unknown role")
		}
		size += len([]rune(m.Content))
	}
	if in.Model == "" || len(in.Model) > 200 || len(in.Messages) == 0 || len(in.Messages) > maxChatParts {
		return nil, badRequest("Choose a model for the AI service in Settings.")
	}
	if size > maxChatText {
		return nil, badRequest("That is too much text for the AI service. Try a shorter selection.")
	}
	body, err := json.Marshal(map[string]any{"model": in.Model, "messages": in.Messages, "stream": false})
	if err != nil {
		return nil, err
	}
	raw, err := s.askAI(r.Context(), chatWait, "/chat/completions", "application/json", body)
	if err != nil {
		return nil, err
	}
	var answer struct {
		Choices []struct {
			Message struct {
				Content json.RawMessage `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if json.Unmarshal(raw, &answer) == nil && len(answer.Choices) > 0 {
		content := answer.Choices[0].Message.Content
		var text string
		if json.Unmarshal(content, &text) != nil {
			var parts []said
			_ = json.Unmarshal(content, &parts)
			for _, p := range parts {
				text += p.Text
			}
		}
		if text = strings.TrimSpace(text); text != "" {
			return said{text}, nil
		}
	}
	return nil, unreadable()
}

func unreadable() error {
	return failed("The AI service sent an answer Atrium cannot read. Check the address in Settings.")
}

// askAI sends something to the AI service of the person, with their key.
func (s *Server) askAI(ctx context.Context, wait time.Duration, path, typ string, body []byte) ([]byte, error) {
	k, err := s.key(ctx, keyAI)
	if err != nil {
		return nil, err
	}
	if k.Value == "" {
		return nil, badRequest("Add your AI key in Settings first.")
	}
	ctx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, k.URL+path, bytes.NewReader(body))
	if err != nil {
		return nil, failed("Could not reach the AI service. Check the address and your connection.")
	}
	if s.outside.safe(req.URL) != nil {
		return nil, failed("Could not reach the AI service. Check the address and your connection.")
	}
	req.Header.Set("Authorization", "Bearer "+k.Value)
	req.Header.Set("Content-Type", typ)
	req.Header.Set("Accept", "application/json")
	status, _, raw, err := s.fetch(req, maxAPIAnswer)
	switch {
	case errors.Is(err, errSlow):
		return nil, failed("The AI service took too long to answer. Try again.")
	case errors.Is(err, errTooMuch):
		return nil, failed("The AI service sent back too much data.")
	case err != nil:
		return nil, failed("Could not reach the AI service. Check the address and your connection.")
	case status >= 200 && status < 300:
		return raw, nil
	case status == http.StatusUnauthorized, status == http.StatusForbidden:
		return nil, failed("The AI service did not accept your key. Check it in Settings.")
	case status == http.StatusNotFound:
		return nil, failed("The AI service has nothing at this address or no such model. Check both in Settings.")
	case status == http.StatusRequestEntityTooLarge:
		return nil, failed("That is too large for the AI service.")
	case status == http.StatusTooManyRequests:
		return nil, failed("The AI service says you are asking too much or are out of credit. Try again later.")
	case status >= 500:
		return nil, failed("The AI service has a problem right now. Try again in a moment.")
	}
	return nil, failed(fmt.Sprintf("The AI service refused this (%d).", status))
}

// aiTranscribe turns a voice message that is kept here into text.
func (s *Server) aiTranscribe(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Model   string `json:"model"`
		MediaID string `json:"media_id"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	meta, err := s.Store.GetMediaMeta(r.Context(), in.MediaID)
	if err != nil {
		return nil, err
	}
	file, size, _, err := s.Media.Reader(in.MediaID)
	if err != nil {
		return nil, failed("Could not read this voice message. Try again.")
	}
	defer func() { _ = file.Close() }()
	if size > maxVoice {
		return nil, badRequest("This audio is too large to transcribe (25 MB at most).")
	}
	data, err := io.ReadAll(io.LimitReader(file, maxVoice))
	if err != nil {
		return nil, failed("Could not read this voice message. Try again.")
	}
	return s.toText(r.Context(), transcribeWait, map[string]string{"model": in.Model}, meta.Mime, data)
}

// aiHear is for hands-free in the app: what was just said.
func (s *Server) aiHear(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Model    string `json:"model"`
		Language string `json:"language"`
		Audio    []byte `json:"audio"`
		// Names are those of contacts, when the person lets them go to the service.
		Names []string `json:"names"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxSaid*3/2)).Decode(&in); err != nil {
		return nil, badRequest("Invalid JSON body")
	}
	if len(in.Audio) == 0 || len(in.Audio) > maxSaid {
		return nil, badRequest("That recording is too long.")
	}
	if in.Language != "nl" {
		in.Language = "en"
	}
	return s.toText(r.Context(), hearWait, map[string]string{"model": in.Model, "language": in.Language,
		"prompt": hint(in.Names)}, "audio/wav", in.Audio)
}

// hint has names that a dictionary does not have. What a service reads of it is little, and it keeps the end.
func hint(names []string) string {
	const most = 700
	text := "Atrium, T3 Code, appje, WhatsApp."
	for _, n := range names {
		if len(text)+len(n)+2 > most {
			break
		}
		text = n + ", " + text
	}
	return text
}

var audioEndings = map[string]string{
	"audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/aac": "aac", "audio/wav": "wav", "audio/x-wav": "wav",
	"audio/webm": "webm", "audio/flac": "flac", "video/mp4": "mp4", "video/webm": "webm",
}

func (s *Server) toText(ctx context.Context, wait time.Duration, fields map[string]string, typ string, data []byte) (any, error) {
	if fields["model"] == "" || len(fields["model"]) > 200 {
		return nil, badRequest("Choose a transcription model in Settings.")
	}
	fields["response_format"] = "json"
	base, _, _ := mime.ParseMediaType(typ)
	ending := audioEndings[base]
	if ending == "" {
		base, ending = "audio/ogg", "ogg"
	}
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	if err := writeForm(form, fields, store.MediaMeta{Name: "voice." + ending, Mime: base}, bytes.NewReader(data)); err != nil {
		return nil, err
	}
	raw, err := s.askAI(ctx, wait, "/audio/transcriptions", form.FormDataContentType(), body.Bytes())
	if err != nil {
		return nil, err
	}
	var out struct {
		Text *string `json:"text"`
	}
	if json.Unmarshal(raw, &out) != nil || out.Text == nil {
		return nil, unreadable()
	}
	return said{strings.TrimSpace(*out.Text)}, nil
}
