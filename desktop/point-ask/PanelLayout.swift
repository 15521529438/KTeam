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
    private let alignment: CGFloat

    init(area: CGRect, in bounds: CGRect, size: CGSize) {
        selection = area
        let below = area.minY - bounds.minY - 9
        let aboveRoom = bounds.maxY - area.maxY - 9
        above = below < max(size.height, 240) && aboveRoom > below
        let right = area.minX + InputLayout.conversationWidth > bounds.maxX && area.maxX > bounds.midX
        alignment = right ? 1 : 0
        corner = CGPoint(x: right ? area.maxX : area.minX, y: above ? area.maxY + 9 : area.minY - 9)
    }

    init(moved frame: CGRect) {
        selection = nil
        corner = CGPoint(x: frame.minX, y: frame.maxY)
        above = false
        alignment = 0
    }

    init(dockedIn bounds: CGRect) {
        selection = nil
        corner = CGPoint(x:bounds.midX,y:bounds.minY + min(48,bounds.height * 0.06))
        above = true
        alignment = 0.5
    }

    func keepingClear(of areas:[CGRect], size:CGSize, in bounds:CGRect) -> PanelAnchor {
        func fits(_ placement:PanelAnchor) -> Bool {
            let bar = placement.frame(for:size,in:bounds).insetBy(dx:-4,dy:-4)
            return !areas.contains(where: { $0.intersects(bar) })
        }
        if fits(self) { return self }
        let dock = PanelAnchor(dockedIn:bounds)
        if fits(dock) { return dock }
        let union = areas.reduce(CGRect.null) { $0.union($1) }
        let group = PanelAnchor(area:union,in:bounds,size:size)
        if fits(group) { return group }
        return PanelAnchor(area:areas.last ?? union,in:bounds,size:size)
    }

    func adjusted(for size: CGSize, in bounds: CGRect) -> PanelAnchor {
        guard let selection else { return self }
        let room = above ? bounds.maxY - selection.maxY : selection.minY - bounds.minY
        guard size.height + 9 > room else { return self }
        return PanelAnchor(area:selection,in:bounds,size:size)
    }

    func frame(for size: CGSize, in bounds: CGRect) -> CGRect {
        let w = min(size.width, bounds.width), h = min(size.height, bounds.height)
        let x = max(bounds.minX, min(corner.x - alignment * w, bounds.maxX - w))
        let y = max(bounds.minY, min(corner.y - (above ? 0 : h), bounds.maxY - h))
        return CGRect(x: x.rounded(), y: y.rounded(), width: w, height: h)
    }
}

// The destination can move while the user types, drags the panel or changes
// displays. Sample its live frame without taking focus or accepting a click.
final class PointFlight {
    private var window: KeyPanel?
    private var timer: Timer?

    static func sample(from start:CGPoint, to end:CGPoint, elapsed:TimeInterval) -> (center:CGPoint, side:CGFloat) {
        let pop = 1 - pow(1 - min(1,elapsed / 0.105),3)
        let progress = min(1,max(0,(elapsed - 0.13) / 0.40))
        let t = progress * progress * (3 - 2 * progress)
        let x = start.x - 9 * pop, y = start.y + 13 * pop
        let lift = min(58,hypot(end.x-x,end.y-y) * 0.14)
        let center = CGPoint(x:x + (end.x-x)*t, y:y + (end.y-y)*t + 4*t*(1-t)*lift)
        return (center, 22 + 24*pop - 22*t*t)
    }

    func stop() {
        timer?.invalidate()
        timer = nil
        window?.orderOut(nil)
        window = nil
    }

    func fly(_ image:NSImage, from start:CGPoint, destination:@escaping () -> CGPoint?, landed:@escaping () -> Void) {
        stop()
        let panel = KeyPanel(CGRect(x:0,y:0,width:68,height:68),overlay:true)
        panel.takesFocus = false
        panel.ignoresMouseEvents = true
        panel.animationBehavior = .none
        panel.level = NSWindow.Level(rawValue:NSWindow.Level.floating.rawValue+2)
        let surface = NSView(frame:panel.frame)
        surface.wantsLayer = true
        panel.contentView = surface
        let shadow = CALayer(), circle = CALayer()
        shadow.shadowOpacity = 0.26
        shadow.shadowRadius = 3
        shadow.shadowOffset = CGSize(width:0,height:-2)
        circle.contents = image.layerContents(forContentsScale:2)
        circle.backgroundColor = NSColor.white.cgColor
        circle.masksToBounds = true
        circle.borderColor = NSColor.white.cgColor
        circle.borderWidth = 1.7
        surface.layer?.addSublayer(shadow)
        shadow.addSublayer(circle)
        window = panel
        let began = ProcessInfo.processInfo.systemUptime
        let driver = Timer(timeInterval:1.0/90,repeats:true) { [weak self,weak panel] timer in
            guard let self, let panel, let end = destination() else {
                timer.invalidate()
                self?.stop()
                return
            }
            let elapsed = ProcessInfo.processInfo.systemUptime - began
            if elapsed >= 0.53 { self.stop(); landed(); return }
            let (center,side) = Self.sample(from:start,to:end,elapsed:elapsed)
            panel.setFrameOrigin(CGPoint(x:round(center.x-34),y:round(center.y-34)))
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            shadow.frame = CGRect(x:34-side/2,y:34-side/2,width:side,height:side)
            shadow.shadowPath = CGPath(ellipseIn:shadow.bounds,transform:nil)
            circle.frame = shadow.bounds
            circle.cornerRadius = side/2
            CATransaction.commit()
        }
        timer = driver
        RunLoop.main.add(driver,forMode:.common)
        driver.fire()
        if window != nil { panel.orderFrontRegardless() }
    }

    deinit { timer?.invalidate() }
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
