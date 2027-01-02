#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
out="${1:-$PWD/build}"
mkdir -p "$out"
out=$(cd "$out" && pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/shendu-ios.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT

xcodebuild -version
plutil -lint Shendu/Info.plist
plutil -lint Shendu.xcodeproj/project.pbxproj
xcrun swiftc Shendu/SiteURL.swift Shendu/ExportFile.swift Shendu/DeviceCache.swift Shendu/ClientBundle.swift Tests/main.swift -o "$tmp/site-tests"
"$tmp/site-tests"
xcrun swiftc -DRECEIPT_TEST -parse-as-library Shendu/ReceiptVision.swift Tests/ReceiptVisionFixture.swift -o "$tmp/receipt-tests"
"$tmp/receipt-tests" | node Tests/vision-fixture.mjs
node build-client.mjs
node --check build/Client/Client.js
node --check build/Client/GlassChrome.js
node --test Tests/*.test.mjs

# Keep Xcode build products, simulator apps and the exported Payload disjoint.
xcodebuild -quiet -project Shendu.xcodeproj -target Shendu -configuration Release \
  -sdk iphoneos ARCHS=arm64 ONLY_ACTIVE_ARCH=NO \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" \
  SYMROOT="$tmp/products" OBJROOT="$tmp/objects" CONFIGURATION_BUILD_DIR="$tmp/device" build
app="$tmp/device/Shendu.app"
test -x "$app/Shendu"
test ! -e "$app/embedded.mobileprovision"
if codesign --display "$app" 2>/dev/null; then
  codesign --remove-signature "$app"
fi
# zipfile preserves Unix executable permissions without adding Finder metadata.
ipa="$out/Shendu-iPhone-unsigned.ipa"
python3 - "$app" "$ipa" <<'PY'
import sys
import zipfile
from pathlib import Path
app = Path(sys.argv[1])
with zipfile.ZipFile(sys.argv[2], "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for item in sorted(app.rglob("*")):
        if item.is_symlink():
            raise ValueError("Unexpected product symlink")
        if item.is_file():
            z.write(item, "Payload/" + item.relative_to(app.parent).as_posix())
PY
python3 Tests/verify_ipa.py "$ipa" build/Client
(cd "$out" && shasum -a 256 Shendu-iPhone-unsigned.ipa > Shendu-iPhone-unsigned.ipa.sha256)
