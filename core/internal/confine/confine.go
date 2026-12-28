// Package confine takes away from a program what it does not need, so that somebody who gets a hold on
// one account of Atrium in the cloud (docs/cloud.md) does not get at the others. All accounts run as the
// same system user, which by itself keeps nothing apart.
//
//   - Private: no other program of the same user can read the memory, which has the keys in it, and a
//     crash does not write it to the disk.
//   - Folder: of the disk, the program can only open its own folder and what every program needs.
//
// It uses what Linux has for this (prctl and Landlock). Elsewhere it does nothing.
package confine

// Folders says whether this system can keep a program to its folder.
func Folders() bool { return folders() }

// Private hides the memory of this program from others and from the disk. It has to be done again after
// every start of a program.
func Private() error { return private() }

// Again keeps this program to the given folder and starts it again with these arguments, as the same
// process with the same input and output. It only returns when that failed. The new start is needed
// because the kernel does this for one thread, and a program in Go has more.
func Again(folder string, args []string) error { return again(folder, args) }
