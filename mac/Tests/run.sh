#!/bin/sh
# Goes through the app as a person would, three times, the last without the server, on a Mac with a screen and Node. Pictures: mac/build/pictures
# (It builds an app of its own, with a name of its own, so that your own Folio isn't touched.)
set -eu
cd "$(dirname "$0")/../.."
ARCHS=$(uname -m) FOLIO_ID=io.github.tennums.folio.test ./mac/build.sh -D SELFTEST Tests/SelfTest.swift
work=$(mktemp -d)
export SAVE_TO="$work/saved" FIRST="$PWD/mac/Tests/nographics.js" PICTURES="$PWD/mac/build/pictures" SERVER=http://localhost:8099 FILES="$work/files/Proefboek.pdf:$work/files/Tweede.pdf:$work/files/klein-old.mobi"
mkdir -p "$PICTURES" "$work/saved"
defaults delete io.github.tennums.folio.test 2>/dev/null || true
node --disable-warning=ExperimentalWarning mac/Tests/server.mjs "$work" >"$work/server.log" 2>&1 &
server=$!
trap 'kill $server 2>/dev/null || true; cat "$work/server.log"; rm -rf "$work"' EXIT
for _ in 1 2 3 4 5 6 7 8 9 10; do grep -q ready "$work/server.log" && break; sleep 1; done
PART=1 mac/build/Folio.app/Contents/MacOS/Folio
PART=2 mac/build/Folio.app/Contents/MacOS/Folio
kill $server
sleep 1
PART=3 mac/build/Folio.app/Contents/MacOS/Folio
