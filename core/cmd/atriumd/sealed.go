package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/bridges"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/vault"
)

// How atriumd cloud keeps the folder of an account sealed (docs/cloud.md). The key of a folder is made
// at random when somebody turns the cloud on. The service has it in memory, and gives it to the
// process of the account through a pipe. On the disk it is only in accounts/<id>.key, sealed with a
// key that the devices of the person have (crypt.CloudKey).

// folderKey is accounts/<id>.key.
type folderKey struct {
	Device string `json:"device"` // the session of the cloud, so that the app can find it
	Sealed []byte `json:"sealed"`
}

var errOldKey = &cloudError{409, "old_key", "The key of your account was replaced, and the chats in the cloud still have the old one. Turn it on from the computer where you replaced the key. Or turn it off first: that removes those chats."}

func sealKey(id string, cloudKey, key []byte) []byte {
	return crypt.SealLocal(cloudKey, "cloud-folder|"+id, key)
}

// open gives the key of the folder, with the first of the given keys that fits.
func (f *folderKey) open(id string, with ...[]byte) []byte {
	for _, k := range with {
		if len(k) != atrest.KeySize {
			continue
		}
		if key, err := crypt.OpenLocal(k, "cloud-folder|"+id, f.Sealed); err == nil {
			return key
		}
	}
	return nil
}

// readFolderKey gives nil for a folder that is not sealed yet.
func readFolderKey(path string) (*folderKey, error) {
	raw, err := os.ReadFile(path) // #nosec G304 -- in the data folder
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	var f folderKey
	if err == nil {
		err = json.Unmarshal(raw, &f)
	}
	return &f, err
}

func (f *folderKey) write(path string) error {
	raw, err := json.Marshal(f)
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	w, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600) // #nosec G304 -- in the data folder
	if err != nil {
		return err
	}
	_, err = w.Write(raw)
	if err = errors.Join(err, w.Sync(), w.Close()); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func keyLine(key []byte) string { return base64.StdEncoding.EncodeToString(key) + "\n" }

func readKey(in *bufio.Reader) (*atrest.Vault, error) {
	line, err := in.ReadString('\n')
	if err != nil {
		return nil, errors.New("there is no key on stdin")
	}
	key, err := base64.StdEncoding.DecodeString(strings.TrimSpace(line))
	if err != nil {
		return nil, errors.New("the key on stdin is not one")
	}
	return atrest.New(key)
}

// sealedFile is in a folder in which nothing is left as an older version stored it.
const sealedFile = "sealed"

func isSealed(dir string) bool {
	_, err := os.Stat(filepath.Join(dir, sealedFile))
	return err == nil
}

// sealFolder seals what an older version stored as it is, before anything opens it. Nothing is left
// to do the second time, and it can be done again when it was interrupted. The sign-in is the last
// one: as long as that is there as it was, the service can go on without a device of the person.
func sealFolder(ctx context.Context, dir string, v *atrest.Vault) error {
	dbs := map[string]string{filepath.Join(dir, "atrium.db"): store.DBName, filepath.Join(dir, "sync", "sync.db"): sync.VaultDB}
	files := []string{}
	for _, in := range []string{filepath.Join(dir, "bridges"), filepath.Join(dir, "move-in", "*", "data")} {
		found, err := filepath.Glob(filepath.Join(in, "*.db"))
		if err != nil {
			return err
		}
		for _, f := range found {
			dbs[f] = bridges.VaultDB(strings.TrimSuffix(filepath.Base(f), ".db"))
			if filepath.Base(f) == "atrium.db" {
				dbs[f] = store.MovingDBName
			}
		}
		keys, err := filepath.Glob(filepath.Join(in, "*.json"))
		if err != nil {
			return err
		}
		files = append(files, keys...)
	}
	files = append(files, filepath.Join(dir, vault.FileName))
	for path, name := range dbs {
		if err := v.SealDB(ctx, name, path); err != nil {
			return err
		}
	}
	for _, f := range files {
		if err := v.SealFile(f); err != nil {
			return err
		}
	}
	md, err := media.NewSealed(filepath.Join(dir, "media"), v)
	if err != nil {
		return err
	}
	md.SetVault(vault.In(dir, v))
	if err = md.SealAll(ctx); err != nil {
		return err
	}
	for _, log := range []string{"slow-sends.log", "slow-sends.log.old"} {
		if err = os.Remove(filepath.Join(dir, log)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	if err = sync.SealLogin(filepath.Join(dir, "sync"), v); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, sealedFile), nil, 0o600)
}
