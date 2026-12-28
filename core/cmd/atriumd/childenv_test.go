package main

import (
	"slices"
	"testing"
)

func TestAnAccountGetsNoSecretsOfTheService(t *testing.T) {
	got := childEnv([]string{"DATABASE_PASSWORD=made-up", "ATRIUM_MAX_FILE_MB=50", "https_proxy=http://10.0.0.1:3128", "ATRIUM_CLOUD_SYNC=https://old", "PATH=/bin", "=C:=C:\\"})
	if want := []string{"ATRIUM_MAX_FILE_MB=50", "https_proxy=http://10.0.0.1:3128"}; !slices.Equal(got, want) {
		t.Fatal(got)
	}
}
