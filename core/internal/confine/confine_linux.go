package confine

import (
	"errors"
	"fmt"
	"os"
	"runtime"
	"syscall"
	"unsafe"

	"golang.org/x/sys/unix"
)

const (
	readFile = unix.LANDLOCK_ACCESS_FS_READ_FILE
	readDir  = readFile | unix.LANDLOCK_ACCESS_FS_READ_DIR
	run      = readFile | unix.LANDLOCK_ACCESS_FS_EXECUTE
	// change is what the program does in its own folder. No programs, devices, sockets or links.
	change = unix.LANDLOCK_ACCESS_FS_WRITE_FILE | unix.LANDLOCK_ACCESS_FS_TRUNCATE |
		unix.LANDLOCK_ACCESS_FS_MAKE_REG | unix.LANDLOCK_ACCESS_FS_MAKE_DIR |
		unix.LANDLOCK_ACCESS_FS_REMOVE_FILE | unix.LANDLOCK_ACCESS_FS_REMOVE_DIR | unix.LANDLOCK_ACCESS_FS_REFER
	// everything of the first version of Landlock; later versions added REFER and TRUNCATE.
	first = unix.LANDLOCK_ACCESS_FS_MAKE_SYM<<1 - 1

	// Before this version a file could not be moved to another folder at all, which the media needs.
	leastABI = 2
)

// needed is what every program may read: names and certificates, the clock, and its limits. What is not
// there is left out. A path to a link stands for what it leads to.
var needed = map[string]uint64{
	"/etc": readDir, "/etc/resolv.conf": readFile, "/etc/hosts": readFile, "/etc/localtime": readFile, "/run/systemd/resolve": readDir,
	"/usr/share": readDir, "/usr/local/share": readDir, "/proc": readDir, "/sys": readDir,
	"/lib": run | readDir, "/lib64": run | readDir, "/usr/lib": run | readDir, "/usr/lib64": run | readDir,
	"/dev/null": readFile | unix.LANDLOCK_ACCESS_FS_WRITE_FILE, "/dev/urandom": readFile, "/dev/random": readFile, "/dev/zero": readFile,
}

func abi() int {
	v, _, no := unix.Syscall(unix.SYS_LANDLOCK_CREATE_RULESET, 0, 0, unix.LANDLOCK_CREATE_RULESET_VERSION)
	if no != 0 {
		return 0 // not in this kernel, or turned off
	}
	return int(v)
}

func folders() bool { return abi() >= leastABI }

func private() error {
	return errors.Join(
		unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0),
		unix.Setrlimit(unix.RLIMIT_CORE, &unix.Rlimit{}),
	)
}

func again(folder string, args []string) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	// All that follows is for this thread, and the program that takes its place gets it. When it fails
	// the thread must not be used for anything else, so it stays locked.
	runtime.LockOSThread()
	if err = restrict(folder, exe); err != nil {
		return err
	}
	return syscall.Exec(exe, append([]string{os.Args[0]}, args...), os.Environ()) // #nosec G204 -- this program itself
}

func restrict(folder, exe string) error {
	v := abi()
	handled := uint64(first | unix.LANDLOCK_ACCESS_FS_REFER)
	if v >= 3 {
		handled |= unix.LANDLOCK_ACCESS_FS_TRUNCATE
	}
	rules := unix.LandlockRulesetAttr{Handled_access_fs: handled}
	if v >= 6 { // it cannot stop the others or talk to them either
		rules.Scoped = unix.LANDLOCK_SCOPE_SIGNAL | unix.LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET
	}
	n, _, no := unix.Syscall(unix.SYS_LANDLOCK_CREATE_RULESET, uintptr(unsafe.Pointer(&rules)), unsafe.Sizeof(rules), 0) // #nosec G103 -- how the kernel takes it
	if no != 0 {
		return fmt.Errorf("make the rules: %w", no)
	}
	set := int(n)
	defer func() { _ = unix.Close(set) }()

	if err := allow(set, folder, (readDir|change)&handled); err != nil {
		return err
	}
	if err := allow(set, exe, run); err != nil {
		return err
	}
	for path, access := range needed {
		if err := allow(set, path, access); err != nil && !errors.Is(err, unix.ENOENT) && !errors.Is(err, unix.EACCES) {
			return err
		}
	}
	for _, name := range []string{"SSL_CERT_FILE", "SSL_CERT_DIR"} { // when the owner has certificates of their own
		if path := os.Getenv(name); path != "" {
			if err := allow(set, path, readDir); err != nil {
				return err
			}
		}
	}
	if err := unix.Prctl(unix.PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0); err != nil {
		return err
	}
	if _, _, no = unix.Syscall(unix.SYS_LANDLOCK_RESTRICT_SELF, uintptr(set), 0, 0); no != 0 {
		return fmt.Errorf("take the rules: %w", no)
	}
	return nil
}

func allow(set int, path string, access uint64) error {
	fd, err := unix.Open(path, unix.O_PATH|unix.O_CLOEXEC, 0)
	if err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	defer func() { _ = unix.Close(fd) }()
	var st unix.Stat_t
	if err = unix.Fstat(fd, &st); err != nil {
		return err
	}
	if st.Mode&unix.S_IFMT != unix.S_IFDIR {
		access &= run | unix.LANDLOCK_ACCESS_FS_WRITE_FILE | unix.LANDLOCK_ACCESS_FS_TRUNCATE // the others are for folders
	}
	rule := unix.LandlockPathBeneathAttr{Allowed_access: access, Parent_fd: int32(fd)}                                                                          // #nosec G115 -- a file descriptor
	if _, _, no := unix.Syscall6(unix.SYS_LANDLOCK_ADD_RULE, uintptr(set), unix.LANDLOCK_RULE_PATH_BENEATH, uintptr(unsafe.Pointer(&rule)), 0, 0, 0); no != 0 { // #nosec G103 -- how the kernel takes it
		return fmt.Errorf("%s: %w", path, no)
	}
	return nil
}
