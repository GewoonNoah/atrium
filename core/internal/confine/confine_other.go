//go:build !linux

package confine

import "errors"

func folders() bool { return false }

func private() error { return nil }

func again(string, []string) error { return errors.New("not possible on this system") }
