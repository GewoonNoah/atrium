package sync

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/binary"
	"fmt"
	"time"
)

// TotpForTests is the code that an authenticator app shows now.
func TotpForTests(secret string) string {
	raw, _ := secretText.DecodeString(secret)
	m := hmac.New(sha1.New, raw)
	_ = binary.Write(m, binary.BigEndian, time.Now().Unix()/30)
	sum := m.Sum(nil)
	return fmt.Sprintf("%06d", binary.BigEndian.Uint32(sum[sum[19]&15:])&0x7fffffff%1_000_000)
}
