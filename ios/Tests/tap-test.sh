#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
device=$1
origin=$2
tmp=$3
port=$(cat "$tmp/port")
if [[ "$origin" != "https://127.0.0.1:$port/" || -e "$tmp/tap-passed" || -e "$tmp/failed" ]]; then
  echo "Expected the current loopback fixture and fresh tap results." >&2
  exit 1
fi
touch "$tmp/tap-test"

# The keyboard probes wait for stable layout. The drag probes signal
# mid-gesture without pausing the swipe for the host to save the image.
out=$4
capture_inputs() {
  for scene in verification verify-input verify-next drag-locked writing restored \
               drag-writing-up drag-writing-down keep-editing drag-editable; do
    marker="$tmp/capture-$scene"
    until [[ -f "$marker" ]]; do
      if [[ -e "$tmp/failed" || -e "$tmp/tap-passed" ]]; then return 1; fi
      sleep 0.08
    done
    xcrun simctl io "$device" screenshot "$out/$scene.png"
    touch "$marker.done"
  done
}
capture_inputs &
capture_pid=$!
trap 'kill "$capture_pid" 2>/dev/null || true' EXIT

# Run on this exact simulator. Parallel clones would not share the fixture's trusted certificate.
if ! TEST_RUNNER_SHENDU_TAP_PORT="$port" xcodebuild test \
  -project Shendu.xcodeproj -scheme TapTests -configuration Debug -sdk iphonesimulator \
  -destination "platform=iOS Simulator,id=$device" -parallel-testing-enabled NO \
  -derivedDataPath "$tmp/tap-derived" -resultBundlePath "$tmp/taps.xcresult" \
  >"$tmp/xctest.log" 2>&1; then
  tail -n 100 "$tmp/xctest.log"
  xcrun xcresulttool get test-results summary --path "$tmp/taps.xcresult" || true
  xcrun xcresulttool export attachments --path "$tmp/taps.xcresult" --output-path "$tmp/attachments" || true
  # xcresulttool exports PNGs by UUID, not their suggested attachment names.
  for shot in "$tmp/attachments"/*.png; do
    if [[ -f "$shot" ]]; then cp "$shot" "$4/tap-${shot##*/}"; fi
  done
  exit 1
fi
grep 'Single tap ' "$tmp/xctest.log" || true

# The WebKit observer independently checks trusted clicks and the visual viewport.
if [[ -f "$tmp/failed" || ! -f "$tmp/tap-passed" ]]; then
  echo "WebKit did not confirm the tap sequence and fixed scale. Check the fixture log." >&2
  exit 1
fi
wait "$capture_pid"
trap - EXIT
echo "Verified single taps, software keyboard, editing visibility, verification actions, chapter navigation, server settings and fixed scale."
