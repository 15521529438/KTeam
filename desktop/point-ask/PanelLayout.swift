import AppKit

struct InputLayout {
    static let conversationWidth: CGFloat = 458
    static let font = NSFont.systemFont(ofSize: 15)
    let width: CGFloat
    let stacked: Bool
    let editorHeight: CGFloat

    init(draft: String, expanded: Bool, direct: Bool, details: Bool, available: CGFloat, recipient: CGFloat = 0) {
        let attributes: [NSAttributedString.Key: Any] = [.font: Self.font]
        let text = draft as NSString
        let length = ceil(text.size(withAttributes: attributes).width)
        let limit = min(available, Self.conversationWidth)
        let compactWidth = direct ? 404 : min(380, max(246, length + 126) + recipient)
        width = min(limit, expanded ? Self.conversationWidth : details ? 392 : compactWidth)
        stacked = draft.contains("\n") || length > (expanded || direct || details ? width - 140 - recipient : min(155, width - 120 - recipient))
        if stacked {
            let rect = (draft + " ").boundingRect(with: NSSize(width: max(1, width - 50), height: 110),
                options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: attributes)
            editorHeight = min(104, max(26, ceil(rect.height) + 8))
        } else {
            editorHeight = 26
        }
    }
}

// Keep the same edge next to the selection throughout typing and submission.
// AppKit screen coordinates can be negative on a secondary display.
struct PanelAnchor {
    private let corner: CGPoint
    let above: Bool
    private let selection: CGRect?
    private let right: Bool

    init(area: CGRect, in bounds: CGRect, size: CGSize) {
        selection = area
        let below = area.minY - bounds.minY - 9
        let aboveRoom = bounds.maxY - area.maxY - 9
        above = below < max(size.height, 240) && aboveRoom > below
        right = area.minX + InputLayout.conversationWidth > bounds.maxX && area.maxX > bounds.midX
        corner = CGPoint(x: right ? area.maxX : area.minX, y: above ? area.maxY + 9 : area.minY - 9)
    }

    init(moved frame: CGRect) {
        selection = nil
        corner = CGPoint(x: frame.minX, y: frame.maxY)
        above = false
        right = false
    }

    func adjusted(for size: CGSize, in bounds: CGRect) -> PanelAnchor {
        guard let selection else { return self }
        let room = above ? bounds.maxY - selection.maxY : selection.minY - bounds.minY
        guard size.height + 9 > room else { return self }
        return PanelAnchor(area:selection,in:bounds,size:size)
    }

    func frame(for size: CGSize, in bounds: CGRect) -> CGRect {
        let w = min(size.width, bounds.width), h = min(size.height, bounds.height)
        let x = max(bounds.minX, min(corner.x - (right ? w : 0), bounds.maxX - w))
        let y = max(bounds.minY, min(corner.y - (above ? 0 : h), bounds.maxY - h))
        return CGRect(x: x.rounded(), y: y.rounded(), width: w, height: h)
    }
}

// Drive the actual hit area and shadow with the same curve as the surface.
// Retarget from the live frame when more input arrives during an animation.
final class PanelMotion {
    private var timer: Timer?
    private var destination: CGRect?

    func stop() {
        timer?.invalidate()
        timer = nil
        destination = nil
    }

    func finish(_ window: NSWindow) {
        let end = destination
        stop()
        if let end { window.setFrame(end, display:true) }
    }

    func move(_ window: NSWindow, to end: CGRect, duration: TimeInterval) {
        guard destination != end else { return }
        stop()
        let start = window.frame
        guard start != end else { return }
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion, duration > 0 else {
            window.setFrame(end, display: true)
            return
        }
        destination = end
        let began = ProcessInfo.processInfo.systemUptime
        let driver = Timer(timeInterval: 1.0 / 90, repeats: true) { [weak self, weak window] timer in
            guard let self, let window, window.isVisible else { timer.invalidate(); return }
            let t = min(1, (ProcessInfo.processInfo.systemUptime - began) / duration)
            func interpolate(_ a: CGFloat, _ b: CGFloat) -> CGFloat {
                (a + (b - a) * (1 - pow(1 - t, 3))).rounded()
            }
            let rect = CGRect(x: interpolate(start.minX, end.minX), y: interpolate(start.minY, end.minY),
                              width: interpolate(start.width, end.width), height: interpolate(start.height, end.height))
            if rect != window.frame { window.setFrame(rect, display: true) }
            if t >= 1 { self.stop(); window.invalidateShadow() }
        }
        timer = driver
        RunLoop.main.add(driver, forMode: .common)
    }

    deinit { timer?.invalidate() }
}
