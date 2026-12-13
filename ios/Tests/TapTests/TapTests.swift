import XCTest

final class TapTests: XCTestCase {
    @MainActor
    func testSingleTapsAndFixedScale() throws {
        continueAfterFailure = false
        let port = try XCTUnwrap(UInt16(ProcessInfo.processInfo.environment["SHENDU_TAP_PORT"] ?? ""))
        let app = XCUIApplication()
        app.launchArguments = ["-ShenduOrigin", "https://127.0.0.1:\(port)/", "-ShenduFullEffects", "NO"]
        app.launch()

        func visible(_ element: XCUIElement) {
            let predicate = NSPredicate(format: "exists == true AND hittable == true")
            let ready = XCTNSPredicateExpectation(predicate: predicate, object: element)
            XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 15), .completed, "Not reachable: \(element)")
        }
        func tap(_ button: XCUIElement) {
            visible(button)
            // Send one physical-coordinate tap, with no accessibility activation or retries.
            button.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }

        let buttons = app.buttons
        let first = buttons.matching(NSPredicate(format: "label == %@ OR label == %@", "关闭提醒", "历史")).firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 30))
        if buttons["关闭提醒"].exists { tap(buttons["关闭提醒"]) }
        visible(buttons["历史"])
        app.webViews.firstMatch.pinch(withScale: 2, velocity: 2)
        tap(buttons["历史"])
        visible(buttons["筛选"])
        tap(buttons["概览"])
        let recap = buttons.matching(NSPredicate(format: "label CONTAINS %@", "绕着公园散步半小时")).firstMatch
        tap(recap)
        tap(buttons["下一章"])
        tap(buttons["上一章"])
        tap(buttons["返回"])
        visible(recap)
    }
}
