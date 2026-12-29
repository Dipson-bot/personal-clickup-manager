#!/bin/bash
# The Mac app, for Apple and Intel chips in one, ready to send: out/ClickUp-Tracker-Light-mac.zip. Run on a Mac.
set -euo pipefail
cd "$(dirname "$0")"
rustup target add aarch64-apple-darwin x86_64-apple-darwin
cargo build --release --locked --target aarch64-apple-darwin
cargo build --release --locked --target x86_64-apple-darwin
ver=$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)
app="out/ClickUp Tracker Light.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
lipo -create -output "$app/Contents/MacOS/clickup-tracker" target/{aarch64,x86_64}-apple-darwin/release/clickup-tracker
# icon.ico is one PNG after a 22-byte head
tail -c +23 icons/icon.ico > out/icon.png
sips -s format icns out/icon.png --out "$app/Contents/Resources/icon.icns" >/dev/null
rm out/icon.png
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>ClickUp Tracker Light</string>
<key>CFBundleIdentifier</key><string>com.rankmetop.clickup-tracker-light</string>
<key>CFBundleExecutable</key><string>clickup-tracker</string>
<key>CFBundleIconFile</key><string>icon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$ver</string>
<key>CFBundleVersion</key><string>$ver</string>
<key>LSMinimumSystemVersion</key><string>11.0</string>
<key>LSUIElement</key><true/>
<key>NSAppleEventsUsageDescription</key><string>So Ranky can shut down, restart or sign out when you ask for it.</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
plutil -lint "$app/Contents/Info.plist"
codesign --force --sign - "$app" # no Apple account: the Mac asks once before it opens it
codesign --verify --strict "$app"
lipo -archs "$app/Contents/MacOS/clickup-tracker"
ditto -c -k --keepParent "$app" out/ClickUp-Tracker-Light-mac.zip
ls -l out
