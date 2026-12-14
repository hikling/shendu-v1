import XCTest

final class TapTests: XCTestCase {
    private struct Target: Decodable {
        let index: Int?
        let x: CGFloat?
        let y: CGFloat?
        let passed: Bool
        let failed: Bool
    }

    @MainActor
    func testSingleTapsAndFixedScale() async throws {
        continueAfterFailure = false
        let port = try XCTUnwrap(UInt16(ProcessInfo.processInfo.environment["SHENDU_TAP_PORT"] ?? ""))
        let origin = "https://127.0.0.1:\(port)/"
        let status = try XCTUnwrap(URL(string: origin + "tap-target"))
        let app = XCUIApplication()
        app.launchArguments = ["-ShenduOrigin", origin, "-ShenduFullEffects", "NO"]
        app.launch()

        // WKWebView can group button labels differently across OS versions.
        // Wait for the fixture to measure the center of each visible, uncovered
        // button in the full-screen viewport. Never retry a missed tap.
        let steps = ["close reminder", "history", "actions", "open verification",
                     "result", "adjustment", "cancel verification", "verified", "expand result",
                     "finance", "date marks", "calendar", "list", "overview", "recap",
                     "next", "previous", "back", "daily", "reflection", "write", "previous",
                     "back", "profile", "server settings"]
        for index in 0...steps.count {
            let deadline = Date().addingTimeInterval(index == 0 ? 50 : 65)
            while true {
                let (data, _) = try await URLSession.shared.data(from: status)
                let target = try JSONDecoder().decode(Target.self, from: data)
                if target.failed || Date() > deadline {
                    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
                    shot.name = "tap-failure"
                    shot.lifetime = .keepAlways
                    add(shot)
                    XCTFail("WebKit did not reach step \(index), last target \(String(describing: target.index))")
                    return
                }
                if index == steps.count && target.passed {
                    let site = app.textFields["site"]
                    XCTAssertTrue(site.waitForExistence(timeout: 10))
                    let cancel = app.buttons["connection.cancel"]
                    XCTAssertTrue(cancel.waitForExistence(timeout: 5))
                    cancel.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
                    XCTAssertFalse(site.exists)
                    return
                }
                if index < steps.count && target.index == index {
                    let x = try XCTUnwrap(target.x)
                    let y = try XCTUnwrap(target.y)
                    XCTAssertTrue((0...1).contains(x) && (0...1).contains(y))
                    if index == 1 { app.pinch(withScale: 2, velocity: 2) }
                    print("Single tap \(index): \(steps[index]) at \(x), \(y)")
                    app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)).tap()
                    if steps[index] == "result" || steps[index] == "adjustment" {
                        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 20))
                        if steps[index] == "result" {
                            // A fresh simulator can present the one-time QuickPath
                            // introduction over the keys. The fixture has no such button.
                            let intro = app.buttons["Continue"]
                            if intro.waitForExistence(timeout: 2), intro.isHittable {
                                intro.tap()
                            }
                        }
                        app.typeText(steps[index] == "result" ? "20" : "30")
                    }
                    break
                }
                try await Task.sleep(nanoseconds: 200_000_000)
            }
        }
    }
}
