import XCTest

final class TapTests: XCTestCase {
    private struct Target: Decodable {
        let index: Int?
        let x: CGFloat?
        let y: CGFloat?
        let passed: Bool
        let failed: Bool
        let completedDrags: Set<String>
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

        func readTarget() async throws -> Target {
            let (data, _) = try await URLSession.shared.data(from: status)
            return try JSONDecoder().decode(Target.self, from: data)
        }

        // WebKit signals each capture on a moving frame. Finish that gesture
        // normally, then keep its page in place until the host saves the PNG.
        // A slow screenshot must never capture the next gesture or the dialog.
        func waitForDrag(_ scene: String, step: Int) async throws {
            let deadline = Date().addingTimeInterval(60)
            while true {
                let state = try await readTarget()
                guard !state.failed, state.index == step, Date() < deadline else {
                    XCTFail("Missing \(scene) capture at step \(step)")
                    return
                }
                if state.completedDrags.contains(scene) { return }
                try await Task.sleep(nanoseconds: 150_000_000)
            }
        }

        // WKWebView can group button labels differently across OS versions.
        // Wait for the fixture to measure the center of each visible, uncovered
        // button in the full-screen viewport. Never retry a missed tap.
        let steps = ["close reminder", "history", "actions", "open verification",
                     "result", "adjustment", "cancel verification", "verified", "expand result",
                     "finance", "date marks", "calendar", "list", "overview", "recap",
                     "next", "previous", "back", "daily", "reflection", "write", "type in draft",
                     "back while typing", "keep editing", "save", "chapters", "first chapter",
                     "back", "profile", "server settings"]
        for index in 0...steps.count {
            let deadline = Date().addingTimeInterval(index == 0 ? 50 : 65)
            while true {
                let target = try await readTarget()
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
                    if steps[index] == "back" {
                        // Both locked and saved chapters start at the bottom. Drag in
                        // the gutter, clear of fields. A fast flick can traverse an
                        // entire short chapter between rendered frames.
                        let high = app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.36))
                        let low = app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.58))
                        let speed = XCUIGestureVelocity(rawValue: 360)
                        high.press(forDuration: 0.05, thenDragTo: low, withVelocity: speed, thenHoldForDuration: 0)
                        try await waitForDrag(index == 17 ? "drag-locked" : "drag-editable", step: index)
                        low.press(forDuration: 0.05, thenDragTo: high, withVelocity: speed, thenHoldForDuration: 0)
                    } else if steps[index] == "back while typing" {
                        // Start beside the first answer. Stay above the keyboard
                        // accessory strip and below the fixed return button. The
                        // final tap still uses the pre-keyboard screen point.
                        let keyboard = app.keyboards.firstMatch
                        XCTAssertTrue(keyboard.exists)
                        let low = app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.43))
                        let high = app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.22))
                        let speed = XCUIGestureVelocity(rawValue: 300)
                        low.press(forDuration: 0.05, thenDragTo: high, withVelocity: speed, thenHoldForDuration: 0)
                        try await waitForDrag("drag-writing-up", step: index)
                        XCTAssertTrue(keyboard.exists)
                        high.press(forDuration: 0.05, thenDragTo: low, withVelocity: speed, thenHoldForDuration: 0)
                        try await waitForDrag("drag-writing-down", step: index)
                        XCTAssertTrue(keyboard.exists)
                    }
                    print("Single tap \(index): \(steps[index]) at \(x), \(y)")
                    app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)).tap()
                    if let value = ["result": "20", "adjustment": "30", "type in draft": "42"][steps[index]] {
                        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 20))
                        // QuickPath can introduce itself on either of the first
                        // two keyboard presentations of a new simulator.
                        let intro = app.buttons["Continue"]
                        if intro.waitForExistence(timeout: 2), intro.isHittable {
                            intro.tap()
                        }
                        app.typeText(value)
                    }
                    break
                }
                try await Task.sleep(nanoseconds: 200_000_000)
            }
        }
    }
}
