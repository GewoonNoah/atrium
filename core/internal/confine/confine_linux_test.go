package confine

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// The test starts this program again: once as it is, which then starts itself confined.
func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == "confined" {
		child(os.Args[2:])
		return
	}
	os.Exit(m.Run())
}

// child tells what it can do. Args: its folder, that of another, the process of another, and "again"
// before the second start.
func child(args []string) {
	if err := Private(); err != nil {
		fmt.Println("failed", err)
		return
	}
	fmt.Println("private")
	mine, other, pid := args[0], args[1], args[2]
	if len(args) == 4 {
		fmt.Println("failed", Again(mine, []string{"confined", mine, other, pid}))
		return
	}
	line, _ := bufio.NewReader(os.Stdin).ReadString('\n')
	fmt.Println("input", strings.TrimSpace(line))
	say := func(what string, err error) { fmt.Println(what, err == nil) }
	open := func(path string) error {
		f, err := os.Open(path)
		if err == nil {
			_ = f.Close()
		}
		return err
	}
	a, b := filepath.Join(mine, "sub"), filepath.Join(mine, "moved")
	say("mkdir", os.Mkdir(a, 0o700))
	say("write", os.WriteFile(filepath.Join(a, "x"), []byte("x"), 0o600))
	say("move", os.Rename(filepath.Join(a, "x"), b))
	say("read", open(b))
	say("remove", os.RemoveAll(a))
	say("certificates", open("/etc/passwd"))
	say("other-read", open(filepath.Join(other, "secret")))
	_, err := os.ReadDir(other)
	say("other-list", err)
	say("other-write", os.WriteFile(filepath.Join(other, "new"), nil, 0o600))
	say("other-steal", os.Rename(filepath.Join(other, "secret"), filepath.Join(mine, "secret")))
	say("other-remove", os.Remove(filepath.Join(other, "secret")))
	say("other-memory", open("/proc/"+pid+"/mem"))
	say("other-env", open("/proc/"+pid+"/environ"))
	say("shell", exec.Command("/bin/sh", "-c", "true").Run())
}

func TestAProgramStaysInItsFolder(t *testing.T) {
	if !Folders() {
		t.Skip("this kernel cannot do it")
	}
	root := t.TempDir()
	mine, other := filepath.Join(root, "a"), filepath.Join(root, "b")
	for _, d := range []string{mine, other} {
		if err := os.Mkdir(d, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(other, "secret"), []byte("s"), 0o600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(os.Args[0], "confined", mine, other, strconv.Itoa(os.Getpid()), "again")
	in, _ := cmd.StdinPipe()
	_, _ = io.WriteString(in, "the key\n")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatal(err, string(out))
	}
	want := "private\nprivate\ninput the key\nmkdir true\nwrite true\nmove true\nread true\nremove true\ncertificates true\n" +
		"other-read false\nother-list false\nother-write false\nother-steal false\nother-remove false\nother-memory false\nother-env false\nshell false\n"
	if string(out) != want {
		t.Errorf("got:\n%s", out)
	}
	if _, err = os.Stat(filepath.Join(other, "secret")); err != nil {
		t.Error(err)
	}
}

// Without Landlock a program of the same user is still kept out of the memory.
func TestTheMemoryIsPrivate(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root reads everything")
	}
	cmd := exec.Command(os.Args[0], "confined", t.TempDir(), t.TempDir(), "1")
	in, _ := cmd.StdinPipe()
	out, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Wait() }()
	defer func() { _ = in.Close() }()
	if line, err := bufio.NewReader(out).ReadString('\n'); err != nil || line != "private\n" { // now it waits for input
		t.Fatal(line, err)
	}
	if f, err := os.Open(fmt.Sprintf("/proc/%d/mem", cmd.Process.Pid)); err == nil {
		_ = f.Close()
		t.Error("the memory can be read")
	}
}
