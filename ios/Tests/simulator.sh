#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
out="${1:-$PWD/build}"
mkdir -p "$out"
out=$(cd "$out" && pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/shendu-sim.XXXXXXXX")
device=""
server=""
cleanup() {
  if [[ -n "$server" ]]; then kill "$server" 2>/dev/null || true; fi
  if [[ -n "$device" ]]; then
    xcrun simctl shutdown "$device" || true
    xcrun simctl delete "$device" || true
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT

# Use a disposable simulator. The loopback certificate is never installed on the Mac or in the app.
export SHENDU_SIM_SDK=$(xcrun --sdk iphonesimulator --show-sdk-version)
model=$(xcrun simctl list devices available --json | python3 -c '
import os, sys, json
devices = json.load(sys.stdin)["devices"]
sdk = "iOS-" + os.environ["SHENDU_SIM_SDK"].replace(".", "-")
runtimes = sorted(devices, key=lambda k: k.endswith(sdk), reverse=True)
for key in runtimes:
    phones = devices[key]
    found = [p for p in phones if p["name"].startswith("iPhone ") and p.get("deviceTypeIdentifier")]
    if found and ".iOS-26-" in key:
        phone = next((p for p in found if "Pro" in p["name"] and "Max" not in p["name"]), found[0])
        print(phone["deviceTypeIdentifier"], key)
        break')
if [[ -z "$model" ]]; then echo "An iOS 26 simulator is required to test Liquid Glass." >&2; exit 1; fi
read -r dtype runtime <<< "$model"
echo "Checking $dtype with $runtime"
device=$(xcrun simctl create ShenduCI "$dtype" "$runtime")
# CI runs on a fresh Mac. Leave developers' simulator preferences alone.
if [[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == "github-hosted" ]]; then
  defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false
fi
xcrun simctl boot "$device"
# Give the simulator its local application identity for Keychain access.
# This does not sign the separate arm64 IPA built by build.sh.
xcodebuild -quiet -project Shendu.xcodeproj -target Shendu -configuration Debug \
  -sdk iphonesimulator ARCHS="$(uname -m)" ONLY_ACTIVE_ARCH=NO CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- \
  SYMROOT="$tmp/products" OBJROOT="$tmp/objects" CONFIGURATION_BUILD_DIR="$tmp/sim" build
xcrun simctl bootstatus "$device" -b
xcrun simctl install "$device" "$tmp/sim/Shendu.app"
bundle=app.shendu.personal
xcrun simctl ui "$device" appearance light
xcrun simctl launch "$device" "$bundle" -AppleLanguages '(zh-Hans)' -AppleLocale zh_CN
sleep 4
xcrun simctl io "$device" screenshot "$out/setup.png"
xcrun simctl ui "$device" appearance dark
sleep 1
xcrun simctl io "$device" screenshot "$out/setup-dark.png"
xcrun simctl ui "$device" appearance light
xcrun simctl terminate "$device" "$bundle"

cat > "$tmp/tls.conf" <<'EOF'
[req]
prompt=no
distinguished_name=dn
x509_extensions=ext
[dn]
CN=localhost
[ext]
basicConstraints=critical,CA:TRUE
keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign
extendedKeyUsage=serverAuth
subjectAltName=DNS:localhost,IP:127.0.0.1
EOF
openssl req -x509 -newkey rsa:2048 -sha256 -days 1 -nodes -config "$tmp/tls.conf" \
  -out "$tmp/cert.pem" -keyout "$tmp/key.pem" 2>/dev/null
openssl x509 -in "$tmp/cert.pem" -out "$tmp/cert.der" -outform der
xcrun simctl keychain "$device" add-root-cert "$tmp/cert.der"
touch "$tmp/screenshots"
python3 Tests/fixture.py "$tmp" &
server=$!
for i in {1..50}; do
  if [[ -s "$tmp/port" ]]; then break; fi
  sleep 0.1
done
origin="https://127.0.0.1:$(cat "$tmp/port")/"
for mode in smooth original; do
  flag=NO
  if [[ "$mode" == original ]]; then
    flag=YES
    xcrun simctl ui "$device" appearance dark
  fi
  xcrun simctl launch "$device" "$bundle" -ShenduOrigin "$origin" -ShenduFullEffects "$flag"
  if [[ "$mode" == smooth ]]; then
    # The same live document must adopt system colors, including while a
    # dialog is open. The fixture keeps each scene mounted until the shot.
    for scene in reminder overview recaps recaps-dark overview-dark finance-dark finance history history-dark anniversaries-dark anniversaries \
                 avatars avatars-dark editor-dark editor back-scrolled review-dark review chapters; do
      marker="$tmp/capture-$scene"
      for i in {1..180}; do
        if [[ -f "$marker" || -f "$tmp/failed" ]]; then break; fi
        sleep 0.2
      done
      xcrun simctl io "$device" screenshot "$out/$scene.png"
      test -f "$marker"
      # Change appearance after recording this state. The next capture
      # request is sent only once WebKit has rendered the new palette.
      case "$scene" in
        recaps|history|avatars|editor) xcrun simctl ui "$device" appearance dark ;;
        finance-dark|anniversaries-dark|editor-dark|review-dark) xcrun simctl ui "$device" appearance light ;;
      esac
      touch "$marker.done"
    done
  fi
  for i in {1..35}; do
    if [[ -f "$tmp/$mode" || -f "$tmp/failed" ]]; then break; fi
    sleep 1
  done
  sleep 1
  xcrun simctl io "$device" screenshot "$out/$mode.png"
  test -f "$tmp/$mode"
  test ! -e "$tmp/failed"
  xcrun simctl terminate "$device" "$bundle"
done
xcrun simctl ui "$device" appearance light
echo "Verified startup, HTTPS, cookies, centered dialogs, native glass bars, anniversary gradients, review navigation, live system appearance and both effects modes."
bash Tests/tap-test.sh "$device" "$origin" "$tmp" "$out"
