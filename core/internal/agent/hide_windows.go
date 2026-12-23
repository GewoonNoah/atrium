package agent

import (
	"os/exec"
	"syscall"
)

const createNoWindow = 0x08000000

// hide keeps a console window from flashing up.
func hide(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
}
