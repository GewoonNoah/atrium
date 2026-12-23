package sync

import (
	"encoding/json"
	"errors"
	"os"

	"github.com/IAMichan/atrium/core/internal/atrest"
)

// keeper reads and writes the sign-in of one folder. The data key in it opens everything the
// account syncs, so an Atrium in the cloud seals it with the key of its folder (internal/atrest).
// Everywhere else state.go says how it is protected.
type keeper struct {
	dir   string
	vault *atrest.Vault // nil elsewhere
}

// load gives nil without an error when nobody is signed in, or the file is of no use here.
func (k *keeper) load() (*Credentials, error) {
	b, err := os.ReadFile(credPath(k.dir))
	if err != nil || !atrest.IsSealed(b) {
		return loadCreds(k.dir)
	}
	if k.vault == nil {
		return nil, ErrLocked
	}
	if b, err = k.vault.Open(credName, b); err != nil {
		return nil, err
	}
	var c Credentials
	if err = json.Unmarshal(b, &c); err != nil || len(c.DataKey) != 32 || c.Token == "" {
		return nil, errors.New("the sealed sign-in is damaged")
	}
	return &c, nil
}

func (k *keeper) save(c *Credentials) error {
	if k.vault == nil {
		return saveCreds(k.dir, c)
	}
	b, err := json.Marshal(c)
	if err != nil {
		return err
	}
	return k.vault.WriteFile(credPath(k.dir), b)
}

func (k *keeper) forget() { deleteCreds(k.dir) }
