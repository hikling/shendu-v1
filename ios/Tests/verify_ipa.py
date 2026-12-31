"""Verify a real unsigned iPhone archive on the build host and the receiving computer."""
import base64
import hashlib
import json
import plistlib
import stat
import struct
import sys
import zipfile
from pathlib import Path, PurePosixPath


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def verify_macho(data):
    magic, arch, _, kind, count, size = struct.unpack_from("<6I", data)
    require((magic, arch, kind) == (0xFEEDFACF, 0x0100000C, 2), "Expected a thin arm64 Mach-O executable")
    offset, end = 32, size + 32
    require(end <= len(data), "Truncated load commands")
    ios = entry = False
    for _ in range(count):
        command, length = struct.unpack_from("<II", data, offset)
        require(length >= 8 and offset + length <= end, "Invalid load command")
        if command == 0x32:  # LC_BUILD_VERSION
            platform, minimum = struct.unpack_from("<II", data, offset + 8)
            ios = platform == 2 and minimum == 0x100000  # iPhoneOS 16.0, not Simulator
        if command == 0x80000028:  # LC_MAIN
            entry = True
        require(command != 0x1D, "Unexpected code signature in device executable")
        offset += length
    require(ios and entry and offset == end, "Missing iOS platform, required minimum or entry point")


def verify(ipa, client_dir=None):
    prefix = "Payload/Shendu.app/"
    with zipfile.ZipFile(ipa) as bundle:
        names = bundle.namelist()
        require(bundle.testzip() is None and len(set(names)) == len(names), "Corrupt or duplicate entries")
        for item in bundle.infolist():
            name = item.filename
            path = PurePosixPath(name)
            require(name.startswith(prefix) and ".." not in path.parts and "\\" not in name, "Unexpected archive path")
            require(not stat.S_ISLNK(item.external_attr >> 16), "Unexpected symlink")
            require("_CodeSignature" not in name and path.suffix not in
                    {".mobileprovision", ".p12", ".p8", ".cer", ".pem", ".sqlite", ".key"}, "Unexpected private file")
        info = plistlib.loads(bundle.read(prefix + "Info.plist"))
        require(info.get("UIUserInterfaceStyle", "Automatic") == "Automatic", "Forced device appearance")
        require(info["CFBundleIdentifier"] == "app.shendu.personal" and info["CFBundleExecutable"] == "Shendu",
                "Incorrect bundle identity")
        require(info["CFBundleDisplayName"] == "慎独" and info["CFBundlePackageType"] == "APPL", "Wrong bundle")
        require(info["CFBundleSupportedPlatforms"] == ["iPhoneOS"] and info["UIDeviceFamily"] == [1],
                "The package must be an iPhone device build")
        require(info["MinimumOSVersion"] == "16.0" and info["CFBundleIcons"]["CFBundlePrimaryIcon"],
                "Missing OS version or app icon")
        require("NSAppTransportSecurity" not in info, "Unexpected ATS exception")
        require(bundle.getinfo(prefix + "Shendu").external_attr >> 16 & 0o111, "Executable bit missing")
        require(bundle.getinfo(prefix + "Assets.car").file_size > 0, "Missing images")
        source = Path(__file__).resolve().parents[1] / "Shendu" / "Fluid.js"
        require(bundle.read(prefix + "Fluid.js").replace(b"\r\n", b"\n") == source.read_bytes().replace(b"\r\n", b"\n"),
                "Wrong performance script")
        require((info["CFBundleShortVersionString"], str(info["CFBundleVersion"])) == ("1.1.19", "21"),
                "Wrong iPhone client version")
        resources = {item[len(prefix + "Client/"):] for item in names if item.startswith(prefix + "Client/")}
        require(resources == {"Client.js", "Viewport.js", "GlassChrome.js", "Rules.json", "licenses.txt"},
                "Missing client resources or unexpected files in the app")
        source = Path(__file__).resolve().parents[1] / "Shendu"
        for name in ("Viewport.js", "GlassChrome.js"):
            require(bundle.read(prefix + "Client/" + name).replace(b"\r\n", b"\n") ==
                    (source / name).read_bytes().replace(b"\r\n", b"\n"), "Wrong packaged " + name)
        script = bundle.read(prefix + "Client/Client.js").decode("utf8")
        mark = (source / "Assets.xcassets" / "Seal.imageset" / "Seal.png").read_bytes()
        require("data:image/png;base64," + base64.b64encode(mark).decode("ascii") in script,
                "Missing bundled mountain artwork")
        for marker in ("data-ios-material", "--review-exit-size", "mobile-ios-tabbar", "phone-chapter-picker", "phone-recaps", "--m-overlay-blur",
                       "/.shendu/iphone-settings", "data-ios-editing", "data-ios-keyboard", "#verify-form", "prefers-color-scheme: dark",
                       "phone-recap-kinds", "data-recap-scene", "--date-wash", "--card-start", "--m-bevel", "--review-exit-top",
                       "--m-glass-clear", "history-disc", "--badge-night", "--card-end",
                       "--entry-bg", "data-category-panel", "sd-category-icon", "data-finance-category",
                       "data:image/svg+xml;base64,", "shenduClient", "shenduCache", "shenduReceiptVision",
                       "/api/finance/receipts/index", "cacheEpoch", "journal-v1", "ledger-v1:"):
            require(marker in script, "Missing iPhone behavior " + marker)
        for marker in ("phone-nav-handle", "上滑打开导航", "test_session=local", "tap-probe.js", "review-smoke.js",
                       "/tap-ready", "/capture-verify", "simulator-only", "image:simulator-probe", "/expire-cache-session"):
            require(marker not in script, "Stale navigation or test code in packaged client")
        rules = json.loads(bundle.read(prefix + "Client/Rules.json"))
        require(rules and all(rule["action"] == {"type": "block"} for rule in rules),
                "Invalid desktop asset exclusions")
        if client_dir is not None:
            for item in resources:
                require(bundle.read(prefix + "Client/" + item) == (client_dir / item).read_bytes(),
                        "Packaged resource changed during the build")
        verify_macho(bundle.read(prefix + "Shendu"))
        print("Verified unsigned arm64 device build:", info["CFBundleShortVersionString"], "iOS", info["MinimumOSVersion"])
    print(hashlib.sha256(ipa.read_bytes()).hexdigest(), ipa.name)


if __name__ == "__main__":
    verify(Path(sys.argv[1]), Path(sys.argv[2]) if len(sys.argv) > 2 else None)
