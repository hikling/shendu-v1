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

# Run on this exact simulator. Parallel clones would not share the fixture's trusted certificate.
TEST_RUNNER_SHENDU_TAP_PORT="$port" xcodebuild -quiet test \
  -project Shendu.xcodeproj -scheme TapTests -configuration Debug -sdk iphonesimulator \
  -destination "platform=iOS Simulator,id=$device" -parallel-testing-enabled NO \
  -derivedDataPath "$tmp/tap-derived"

# The WebKit observer independently checks trusted clicks and the visual viewport.
if [[ -f "$tmp/failed" || ! -f "$tmp/tap-passed" ]]; then
  echo "WebKit did not confirm the tap sequence and fixed scale. Check the fixture log." >&2
  exit 1
fi
echo "Verified single taps, chapter navigation and fixed scale after a simulator pinch."
