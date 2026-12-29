#!/bin/sh
# Builds mac/build/Folio.app, for Apple silicon and Intel. Needs only Apple's command line tools: xcode-select --install
#   ./mac/build.sh [extra options for swiftc]
set -eu
cd "$(dirname "$0")"
app=build/Folio.app
rm -rf build
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
for arch in arm64 x86_64; do
  swiftc -O -swift-version 5 -target "$arch-apple-macos14.0" "$@" -o "build/Folio-$arch" Sources/*.swift
done
lipo -create build/Folio-arm64 build/Folio-x86_64 -output "$app/Contents/MacOS/Folio"
rm build/Folio-arm64 build/Folio-x86_64
cp Info.plist "$app/Contents/Info.plist"
[ -z "${FOLIO_ID:-}" ] || plutil -replace CFBundleIdentifier -string "$FOLIO_ID" "$app/Contents/Info.plist"
cp Folio.icns Sources/bridge.js "$app/Contents/Resources/"
# (signed for this Mac alone: there is no Apple developer account behind it)
codesign --force --sign - "$app"
echo "mac/$app"
