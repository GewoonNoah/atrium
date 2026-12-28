package sqlitedb

import "os"

// Private makes a database that is open readable only by its owner, with the files SQLite keeps next
// to it. SQLite makes a new file readable for everybody and gives those files the mode of the
// database. The data folder is closed to others already, so a disk that knows no modes is no reason
// to stop.
func Private(path string) {
	for _, end := range []string{"", "-wal", "-shm"} {
		_ = os.Chmod(path+end, 0o600)
	}
}
