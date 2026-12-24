package agent

import (
	"cmp"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/IAMichan/atrium/core/internal/model"
)

// Files are read and written by the program that the agent started, with the paths of the agent.

const maxView = 5 << 20

// picture is a result that an agent can look at.
type picture struct {
	mime string
	data []byte
}

func (p picture) content() map[string]string {
	return map[string]string{"type": "image", "mimeType": p.mime, "data": base64.StdEncoding.EncodeToString(p.data)}
}

func openFile(path string) (*os.File, int64, error) {
	f, err := os.Open(path) // #nosec G304 -- the agent names a file that it can read itself
	if err != nil {
		return nil, 0, fmt.Errorf("cannot read %s", path)
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		_ = f.Close()
		return nil, 0, fmt.Errorf("%s is not a file", path)
	}
	return f, info.Size(), nil
}

// uploadFile puts a file in Atrium, ready to be sent, and gives its id.
func uploadFile(ctx context.Context, c *client, path string) (string, error) {
	f, size, err := openFile(path)
	if err != nil {
		return "", err
	}
	defer func() { _ = f.Close() }()
	res, err := c.send(ctx, "POST", query("/files", "name", filepath.Base(path)), f, size)
	if err != nil {
		return "", err
	}
	out, err := c.read(ctx, res)
	if err != nil {
		return "", err
	}
	m, _ := out.(map[string]any)
	return asString(m["media_id"]), nil
}

func setGroupPhoto(ctx context.Context, c *client, a args) (any, error) {
	route := path("/chats/%s/avatar", a.str("chat_id"))
	if a.flag("remove") {
		return c.call(ctx, "DELETE", route, nil)
	}
	f, size, err := openFile(a.str("path"))
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	res, err := c.send(ctx, "PUT", route, f, size)
	if err != nil {
		return nil, err
	}
	return c.read(ctx, res)
}

func viewImage(ctx context.Context, c *client, a args) (any, error) {
	res, err := c.send(ctx, "GET", path("/media/%s", a.str("media_id"))+"?w=512", nil, -1)
	if err != nil {
		return nil, err
	}
	defer func() { _ = res.Body.Close() }()
	kind, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	switch kind {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
	default:
		return nil, errors.New("this is not a photo that can be shown. Use download_file")
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, maxView+1))
	if err != nil {
		return nil, err
	}
	if len(data) > maxView {
		return nil, errors.New("this photo is too large to show. Use download_file")
	}
	return picture{kind, data}, nil
}

func downloadFile(ctx context.Context, c *client, a args) (any, error) {
	id := a.str("media_id")
	res, err := c.send(ctx, "GET", path("/media/%s", id), nil, -1)
	if err != nil {
		return nil, err
	}
	defer func() { _ = res.Body.Close() }()
	name := a.str("name")
	if name == "" {
		_, params, _ := mime.ParseMediaType(res.Header.Get("Content-Disposition"))
		name = params["filename"]
	}
	if name == "" {
		name = id[:min(len(id), 12)] + extension(res)
	}
	return save(res.Body, a.str("folder"), name)
}

func downloadMailFile(ctx context.Context, c *client, id, name, folder string) (any, error) {
	res, err := c.send(ctx, "GET", query(path("/mail/messages/%s/file", id), "name", name), nil, -1)
	if err != nil {
		return nil, err
	}
	defer func() { _ = res.Body.Close() }()
	_, params, _ := mime.ParseMediaType(res.Header.Get("Content-Disposition"))
	return save(res.Body, folder, cmp.Or(params["filename"], name, "file"))
}

func extension(res *http.Response) string {
	kind, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	common := map[string]string{
		"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif",
		"video/mp4": ".mp4", "audio/ogg": ".ogg", "audio/mpeg": ".mp3",
	}
	if ext := common[kind]; ext != "" {
		return ext
	}
	if known, _ := mime.ExtensionsByType(kind); len(known) > 0 {
		return known[0]
	}
	return ""
}

func exportChat(ctx context.Context, c *client, a args) (any, error) {
	format, title := cmp.Or(a.str("format"), "txt"), "chat"
	if out, err := c.call(ctx, "GET", path("/chats/%s", a.str("chat_id")), nil); err != nil {
		return nil, err
	} else if chat, ok := out.(map[string]any); ok {
		title = cmp.Or(asString(chat["title"]), title)
	}
	res, err := c.send(ctx, "GET", path("/chats/%s/export", a.str("chat_id"))+"?format="+format, nil, -1)
	if err != nil {
		return nil, err
	}
	defer func() { _ = res.Body.Close() }()
	return save(res.Body, a.str("folder"), title+"."+format)
}

// safeName makes a name from a stranger fit to be a file name on every system.
func safeName(name string) string {
	name = strings.Map(func(r rune) rune {
		if strings.ContainsRune(`<>:"/\|?*`, r) {
			return '_'
		}
		return r
	}, model.CleanFileName(name))
	name = strings.TrimRight(strings.TrimLeft(name, ". "), ". ")
	for len(name) > 150 {
		ext := filepath.Ext(name)
		if len(ext) > 20 {
			ext = ""
		}
		stem := []rune(strings.TrimSuffix(name, ext))
		name = string(stem[:len(stem)-1]) + ext
	}
	stem, _, _ := strings.Cut(strings.ToUpper(name), ".")
	switch strings.TrimRight(stem, "0123456789 ") {
	case "CON", "PRN", "AUX", "NUL", "COM", "LPT": // names of devices on Windows
		name = "_" + name
	}
	return cmp.Or(name, "file")
}

// save writes a new file. It never replaces one, and leaves nothing behind when it fails.
func save(from io.Reader, folder, name string) (any, error) {
	if folder == "" {
		folder = filepath.Join(os.TempDir(), "atrium-agent")
		if err := os.MkdirAll(folder, 0o700); err != nil {
			return nil, err
		}
	} else if info, err := os.Stat(folder); err != nil || !info.IsDir() {
		return nil, fmt.Errorf("the folder %s does not exist", folder)
	}
	name = safeName(name)
	ext := filepath.Ext(name)
	var f *os.File
	for n := 1; ; n++ {
		target := name
		if n > 1 {
			target = fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(name, ext), n, ext)
		}
		var err error
		f, err = os.OpenFile(filepath.Join(folder, target), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600) // #nosec G304 -- a new file with a cleaned name
		if err == nil {
			break
		}
		if !errors.Is(err, os.ErrExist) || n == 1000 {
			return nil, err
		}
	}
	size, err := io.Copy(f, from)
	err = errors.Join(err, f.Close())
	if err != nil {
		_ = os.Remove(f.Name())
		return nil, errors.New("the file could not be saved completely")
	}
	full, _ := filepath.Abs(f.Name())
	return map[string]any{"path": full, "size": size}, nil
}
