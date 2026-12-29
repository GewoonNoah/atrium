#!/bin/bash
# Across two steps of the same Mac job. The second step reads the exit code
# from the pipe and prints the command's log, including when the command failed.
set -euo pipefail

task="$RUNNER_TEMP/$2"
case "$1" in
  start)
    shift 2
    mkfifo "$task.result"
    (
      trap 'echo "$?" > "$task.result"' EXIT
      "$@"
    ) </dev/null > "$task.log" 2>&1 &
    ;;
  finish)
    # Open both ends so the timeout also covers a missing writer.
    exec 3<> "$task.result"
    read -r -t 600 result <&3 || result=1
    cat "$task.log"
    exit "$result"
    ;;
  *) exit 2 ;;
esac
