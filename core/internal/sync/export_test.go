package sync

import "encoding/json"

// Forge writes fields of a record as a computer that has the key of the account but not the
// manners of Atrium. The next round sends it.
func (e *Engine) Forge(typ, key string, fields map[string]any) {
	e.mu.Lock()
	defer e.mu.Unlock()
	id := typ + "|" + key
	r := e.recs[id]
	if r == nil {
		r = &rec{Type: typ, Key: key, Fields: map[string]field{}}
		e.recs[id] = r
	}
	for n, v := range fields {
		f := field{H: e.stamp()}
		if v != nil {
			f.V = jb(v)
		}
		r.Fields[n] = f
	}
	_ = e.st.saveRecs([]*rec{r})
}

// ForgePassword seals a password the way Atrium does.
func (e *Engine) ForgePassword(key string, at any, password string) {
	raw := sealPass(e.creds, key, sealedPass{Password: password})
	var p sealedPass
	if json.Unmarshal(jb(at), &p.At) == nil {
		p.Password = password
		raw = sealPass(e.creds, key, p)
	}
	e.Forge(typeMailPass, key, map[string]any{passField: raw})
}

// Records gives the live values of the records of a type, as this computer has them.
func (e *Engine) Records(typ string) map[string]map[string]json.RawMessage {
	e.mu.Lock()
	defer e.mu.Unlock()
	out := map[string]map[string]json.RawMessage{}
	for _, r := range e.recs {
		if live, ok := r.wire().Live(); r.Type == typ && ok && len(live) > 0 {
			out[r.Key] = live
		}
	}
	return out
}

// Unsent is how many records the server does not have yet.
func (e *Engine) Unsent() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return len(e.dirty())
}

// Unlearn makes a field of a record as an Atrium leaves it that does not know that field yet: what
// the account says is kept, and was never used here.
func (e *Engine) Unlearn(typ, key, name string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	r := e.recs[typ+"|"+key]
	f := r.Fields[name]
	f.A = nil
	r.Fields[name] = f
	_ = e.st.saveRecs([]*rec{r})
}
