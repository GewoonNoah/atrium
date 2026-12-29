package agent

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestKeysAndPasswordsAreNotSent(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	c := &client{dir: filepath.Join(home, "data", "agent")}
	opens(t, c, home, map[string]bool{
		"plan.pdf": true, ".t3/worktrees/a/notes.md": true, ".sshd-notes/a.txt": true, "database.txt": true, ".claude/plans/a.md": true,
		".ssh/id_ed25519": false, ".SSH/config": false, ".aws/credentials": false, ".netrc": false, ".config/gh/hosts.yml": false,
		"AppData/Roaming/GitHub CLI/hosts.yml": false, ".claude/.credentials.json": false,
		"data/atrium.db": false, "data/agent/access.json": false,
	})
	link := filepath.Join(home, "holiday.jpg")
	if err := os.Symlink(filepath.Join(home, ".ssh", "id_ed25519"), link); err != nil {
		t.Skip(err)
	}
	if f, _, err := c.openFile(link); err == nil {
		_ = f.Close()
		t.Error("a link to a key was opened")
	}
}

func TestTheFolderOfTheAppIsNotSent(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	opens(t, &client{dir: filepath.Join(home, "config", "Atrium", "core", "agent")}, home, map[string]bool{
		"config/Atrium/Partitions/mail-1/Network/Cookies": false, "config/Atrium/secrets.json": false,
		"config/Atrium/core/atrium.db": false, "config/other/a.txt": true,
	})
	// A data folder that somebody chose in the home folder does not close everything there.
	opens(t, &client{dir: filepath.Join(home, "core", "agent")}, home, map[string]bool{"core/atrium.db": false, "plan.pdf": true})
}

// A home folder can be a link, such as to another disk.
func TestAHomeFolderThatIsALink(t *testing.T) {
	home := filepath.Join(t.TempDir(), "home")
	if err := os.Symlink(t.TempDir(), home); err != nil {
		t.Skip(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	opens(t, &client{dir: filepath.Join(home, "core", "agent")}, home, map[string]bool{"core/atrium.db": false, "plan.pdf": true, ".ssh/id_ed25519": false})
}

// An agent that only reads names the folder, so it may not put a new file anywhere else.
func TestFilesAreOnlySavedInTheDownloadFolder(t *testing.T) {
	base := downloads(t)
	outside := t.TempDir()
	inside := filepath.Join(base, "trip")
	if err := os.Mkdir(inside, 0o700); err != nil {
		t.Fatal(err)
	}
	refused := []string{outside, filepath.Dir(base), base + "-other", filepath.Join(base, ".."), inside + "/../.."}
	if err := os.Mkdir(base+"-other", 0o700); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(base, "link")
	if err := os.Symlink(outside, link); err == nil {
		refused = append(refused, link)
	}
	for _, folder := range refused {
		if _, err := save(strings.NewReader("x"), folder, "x.desktop"); err == nil || !strings.Contains(err.Error(), "the user can move") {
			t.Errorf("%s: %v", folder, err)
		}
	}
	if left, _ := os.ReadDir(outside); len(left) != 0 {
		t.Errorf("saved outside: %v", left)
	}
	for _, folder := range []string{"", base, inside} {
		out, err := save(strings.NewReader("x"), folder, "a.txt")
		if err != nil {
			t.Errorf("%q: %v", folder, err)
			continue
		}
		path, _ := out.(map[string]any)["path"].(string)
		if raw, err := os.ReadFile(path); err != nil || string(raw) != "x" {
			t.Errorf("%q: %s %q %v", folder, path, raw, err)
		}
	}
}

// downloads gives a test its own download folder.
func downloads(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	t.Setenv("TMPDIR", root)
	t.Setenv("TMP", root)
	base, err := downloadFolder("")
	if err != nil {
		t.Fatal(err)
	}
	return base
}

// opens makes files in home and checks which of them can be sent.
func opens(t *testing.T, c *client, home string, files map[string]bool) {
	t.Helper()
	for name, ok := range files {
		path := filepath.Join(home, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
		f, _, err := c.openFile(path)
		if err == nil {
			_ = f.Close()
		}
		if (err == nil) != ok {
			t.Errorf("%s: %v", name, err)
		}
	}
}
