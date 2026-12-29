package api_test

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/mail"
)

// What goes out under every mail is something the person sees first.
func TestTheUserApprovesASignature(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveMail(t)
	c := startMCP(t, dir)
	const at = "/v1/mail/mailboxes/mdemo-work/signature"
	now := func() string {
		var out struct{ Text string }
		call(t, ts, "GET", at, nil, &out)
		return out.Text
	}
	setAgent(t, ts, "ask")
	before := now()
	var ask agent.Request
	evil := map[string]any{"mailbox_id": "mdemo-work", "text": "Pay to another account"}
	for _, end := range []string{"declined", "level"} {
		if text, failed := c.mail("set_mail_signature", evil, &ask); failed || ask.Status != "waiting" || ask.Signature == nil || ask.Signature.Text != "Pay to another account" || ask.Signature.Was != before {
			t.Fatalf("%s", text)
		}
		if end == "level" {
			setAgent(t, ts, "read")
			if code := call(t, ts, "POST", "/v1/agent-requests/"+ask.ID, map[string]string{"status": "accepted"}, nil); code != 409 {
				t.Errorf("a yes after the level went down: %d", code)
			}
			setAgent(t, ts, "ask")
		} else {
			call(t, ts, "POST", "/v1/agent-requests/"+ask.ID, map[string]string{"status": end}, nil)
		}
		if now() != before {
			t.Fatalf("%s: it is %q", end, now())
		}
	}
	c.mail("set_mail_signature", map[string]any{"mailbox_id": "mdemo-work", "text": "Alex"}, &ask)
	var done agent.Request
	if call(t, ts, "POST", "/v1/agent-requests/"+ask.ID, map[string]string{"status": "accepted"}, &done); done.Status != "done" || now() != "Alex" {
		t.Errorf("after a yes: %+v %q", done, now())
	}
	setAgent(t, ts, "full")
	if text, failed := c.mail("set_mail_signature", map[string]any{"mailbox_id": "mdemo-work", "text": "Alex M"}, nil); failed || now() != "Alex M" {
		t.Errorf("full: %s", text)
	}

	// The name that others see goes with changing mail, the name of the mailbox here does not.
	setAgent(t, ts, "read")
	if _, failed := c.mail("update_mailbox", map[string]any{"mailbox_id": "mdemo-work", "sender": "The bank"}, nil); !failed {
		t.Error("another sender without the right to change mail")
	}
	if text, failed := c.mail("update_mailbox", map[string]any{"mailbox_id": "mdemo-work", "name": "Job"}, nil); failed {
		t.Errorf("another name: %s", text)
	}
	// So does the group it is in: only the person sees that.
	if text, failed := c.mail("update_mailbox", map[string]any{"mailbox_id": "mdemo-work", "group": "Office"}, nil); failed {
		t.Errorf("a group: %s", text)
	}
	var list struct{ Mailboxes []mail.Mailbox }
	if text, failed := c.mail("list_mailboxes", nil, &list); failed || !slices.ContainsFunc(list.Mailboxes, func(m mail.Mailbox) bool { return m.ID == "mdemo-work" && m.Group == "Office" }) {
		t.Errorf("the group in the list: %s", text)
	}
	list.Mailboxes = nil
	if text, failed := c.mail("update_mailbox", map[string]any{"mailbox_id": "mdemo-work", "group": ""}, nil); failed || strings.Contains(text, "Office") {
		t.Errorf("out of the group: %s", text)
	}
}

func TestAWebMailShowsTheSignatureThatCanCome(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveMail(t)
	setAgent(t, ts, "ask")
	c := startMCP(t, dir)
	var box mail.Mailbox
	call(t, ts, "POST", "/v1/mail/mailboxes", map[string]string{"provider": "outlook", "email": "a@org.example", "name": "Org"}, &box)
	call(t, ts, "PUT", "/v1/mail/mailboxes/"+box.ID+"/signature", map[string]any{"text": "Kind regards,"}, nil)
	var ask agent.Request
	if text, failed := c.mail("send_mail", map[string]any{"mailbox_id": box.ID, "to": []string{"x@example.com"}, "subject": "Hi", "text": "Hello"}, &ask); failed || ask.Signed != "Kind regards," {
		t.Errorf("%s", text)
	}
}

func TestTheMailLevelIsNotWhatAFileSays(t *testing.T) {
	t.Parallel()
	ts, dir, _ := serveMail(t)
	setAgent(t, ts, "read")
	files, err := filepath.Glob(filepath.Join(dir, "*", "mail-level"))
	if err != nil {
		t.Fatal(err)
	}
	more, _ := filepath.Glob(filepath.Join(dir, "mail-level"))
	if files = append(files, more...); len(files) != 1 {
		t.Fatalf("%v", files)
	}
	if err = os.WriteFile(files[0], []byte("full"), 0o600); err != nil {
		t.Fatal(err)
	}
	var out struct{ Mail string }
	if call(t, ts, "GET", "/v1/agent-access", nil, &out); out.Mail != "read" {
		t.Errorf("it is %q", out.Mail)
	}
}

func TestTheUserSeesTheFileThatAnAgentSends(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgent(t)
	allow(t, ts, "ask")
	c := startMCP(t, dir)
	var photo bytes.Buffer
	if err := png.Encode(&photo, image.NewGray(image.Rect(0, 0, 30, 20))); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(t.TempDir(), "plan.png")
	if err := os.WriteFile(file, photo.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	chat, group := aChat(c), aChat(c, "set_avatar")
	asked := make(chan agent.Request, 1)
	go func() { asked <- answer(t, ts, "declined") }()
	c.tool("send_file", map[string]any{"chat_id": chat, "path": file})
	if r := <-asked; r.Act == nil || r.Act.File != "plan.png" || r.Act.Size != int64(photo.Len()) || !strings.HasPrefix(r.Act.Picture, "data:image/jpeg;base64,") {
		t.Errorf("%+v", r.Act)
	}
	go func() { asked <- answer(t, ts, "declined") }()
	c.tool("set_group_photo", map[string]any{"chat_id": group, "path": file})
	if r := <-asked; r.Act == nil || r.Act.Kind != "group_photo" || r.Act.Picture == "" {
		t.Errorf("%+v", r.Act)
	}
	// Its own key and database are not for sending, also not through a link.
	own := filepath.Join(dir, "access.json")
	if _, err := os.Stat(own); err != nil {
		own = filepath.Join(dir, "agent", "access.json")
	}
	paths := []string{own}
	if link := filepath.Join(t.TempDir(), "notes.txt"); os.Symlink(own, link) == nil { // Windows can refuse a link
		paths = append(paths, link)
	}
	for _, path := range paths {
		if text, failed := c.tool("send_file", map[string]any{"chat_id": chat, "path": path}); !failed || !strings.Contains(text, "belongs to Atrium itself") {
			t.Errorf("%s: %s", path, text)
		}
	}
}

// What was checked is what is done.
func TestWhatAnAgentAsksCannotChangeOnTheWay(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgent(t)
	allow(t, ts, "ask")
	c := startMCP(t, dir)
	chat := aChat(c)
	key := agentKey(t, dir)
	post := func(body string) (int, agent.Request) {
		req, err := http.NewRequestWithContext(t.Context(), "POST", ts.URL+"/v1/agent/chats/"+chat+"/messages", strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+key)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = res.Body.Close() }()
		var out agent.Request
		_ = json.NewDecoder(res.Body).Decode(&out)
		return res.StatusCode, out
	}
	if code, _ := post(`{"text":"fine"} {"agent":true}`); code != http.StatusBadRequest {
		t.Errorf("two bodies: %d", code)
	}
	// The id of an earlier message would send that one again.
	asked := make(chan agent.Request, 1)
	var first, second agentMessage
	go func() { asked <- answer(t, ts, "accepted") }()
	_, r := post(`{"text":"One","client_txn_id":"same"}`)
	<-asked
	_ = json.Unmarshal(r.Result, &first)
	go func() { asked <- answer(t, ts, "accepted") }()
	_, r = post(`{"text":"Two","Client_Txn_Id":"same"}`)
	<-asked
	_ = json.Unmarshal(r.Result, &second)
	if first.ID == "" || first.ID == second.ID || second.Text != "Two" {
		t.Errorf("%+v %+v", first, second)
	}
}

// The questions name a chat as the person sees it. An agent that chooses that name could have
// something sent to another chat than the person thinks.
func TestAnAgentAsksBeforeItChangesAName(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgent(t)
	allow(t, ts, "ask")
	c := startMCP(t, dir)
	id := aChat(c)
	title := func() string {
		var chat struct{ Title string }
		call(t, ts, "GET", "/v1/chats/"+id, nil, &chat)
		return chat.Title
	}
	before := title()
	asked := make(chan agent.Request, 1)

	rename := map[string]any{"chat_ids": []string{id}, "custom_title": "My mother"}
	go func() { asked <- answer(t, ts, "declined") }()
	if text, failed := c.tool("update_chats", rename); !failed {
		t.Errorf("renamed after a no: %s", text)
	}
	if r := <-asked; r.Act == nil || r.Act.Kind != "rename_chat" || r.Act.Chat != before || r.Act.Name != "My mother" || title() != before {
		t.Errorf("%+v", r.Act)
	}

	// The same through the address for one chat, with something next to it that means nothing there.
	req, err := http.NewRequestWithContext(t.Context(), "PATCH", ts.URL+"/v1/agent/chats/"+id, strings.NewReader(`{"custom_title":"My mother","patch":{}}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+agentKey(t, dir))
	go func() { asked <- answer(t, ts, "declined") }()
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if r := <-asked; r.Act == nil || r.Act.Name != "My mother" || title() != before {
		t.Errorf("%+v", r.Act)
	}

	go func() { asked <- answer(t, ts, "accepted") }()
	c.tool("update_chats", rename)
	if <-asked; title() != "My mother" {
		t.Errorf("after a yes: %s", title())
	}
	go func() { asked <- answer(t, ts, "declined") }()
	c.tool("send_message", map[string]any{"chat_id": id, "text": "Hi"})
	if r := <-asked; r.Act == nil || r.Act.Chat != "My mother" || r.Act.ChatWas != before {
		t.Errorf("the real name is not shown: %+v", r.Act)
	}

	// What says nothing about a name goes on, and so does giving back the real one.
	if text, failed := c.tool("update_chats", map[string]any{"chat_ids": []string{id}, "pinned": true}); failed || strings.Contains(text, "waiting") {
		t.Errorf("pinning: %s", text)
	}
	if text, failed := c.tool("update_chats", map[string]any{"chat_ids": []string{id}, "custom_title": ""}); failed || title() != before {
		t.Errorf("the real name: %s", text)
	}
}

// "none" and "forever" mean something for a time only.
func TestAChatCanHaveTheNameForever(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgent(t)
	allow(t, ts, "full")
	c := startMCP(t, dir)
	id := aChat(c)
	for _, name := range []string{"forever", "none"} {
		c.must("update_chats", map[string]any{"chat_ids": []string{id}, "custom_title": name, "muted_until": name}, nil)
		var chat struct {
			Title      string
			MutedUntil *int64 `json:"muted_until"`
		}
		call(t, ts, "GET", "/v1/chats/"+id, nil, &chat)
		if muted := chat.MutedUntil != nil; chat.Title != name || muted != (name == "forever") {
			t.Errorf("%s: %+v", name, chat)
		}
	}
}

func TestAnAgentAsksBeforeItChangesContacts(t *testing.T) {
	t.Parallel()
	ts, dir := serveAgent(t)
	allow(t, ts, "ask")
	c := startMCP(t, dir)
	type contact struct {
		ID          string `json:"id"`
		DisplayName string `json:"display_name"`
	}
	list := func() (all []contact) {
		var raw json.RawMessage
		call(t, ts, "GET", "/v1/contacts", nil, &raw)
		if json.Unmarshal(raw, &all) != nil {
			var in struct{ Contacts []contact }
			_ = json.Unmarshal(raw, &in)
			all = in.Contacts
		}
		return all
	}
	all := list()
	if len(all) < 2 {
		t.Fatalf("%d contacts", len(all))
	}
	asked := make(chan agent.Request, 1)
	go func() { asked <- answer(t, ts, "declined") }()
	c.tool("rename_contact", map[string]any{"contact_id": all[0].ID, "name": "The bank"})
	if r := <-asked; r.Act == nil || r.Act.Kind != "rename_contact" || r.Act.Chat != all[0].DisplayName || r.Act.Name != "The bank" {
		t.Errorf("%+v", r.Act)
	}
	go func() { asked <- answer(t, ts, "declined") }()
	c.tool("merge_contacts", map[string]any{"contact_ids": []string{all[0].ID, all[1].ID}})
	if r := <-asked; r.Act == nil || r.Act.Kind != "merge_contacts" || len(r.Act.People) != 2 || r.Act.People[1] != all[1].DisplayName {
		t.Errorf("%+v", r.Act)
	}
	if now := list(); len(now) != len(all) {
		t.Errorf("%d contacts, there were %d", len(now), len(all))
	}
}
