import AppKit
import ApplicationServices
import MachO

enum PointPermission:String {
    case accessibility
    case screenRecording = "screen-recording"

    var title:String { self == .accessibility ? "辅助功能" : "屏幕录制" }
    var pane:URL {
        let section = self == .accessibility ? "Privacy_Accessibility" : "Privacy_ScreenCapture"
        return URL(string:"x-apple.systempreferences:com.apple.preference.security?" + section)!
    }
    var granted:Bool {
        self == .accessibility ? AXIsProcessTrusted() : CGPreflightScreenCaptureAccess()
    }

    static func request(_ event:[String:Any]) -> Self? {
        guard event.count == 2, event["type"] as? String == "permission",
              let name = event["permission"] as? String else { return nil }
        return Self(rawValue:name)
    }

    // KTeamPoint is a bundled executable. Only offer the actual parent app,
    // even if multiple copies are installed or the application was renamed.
    static func owner(identifier:String?, app:URL?, executable:URL?) -> URL? {
        guard identifier == "com.kteam.desktop", let app, app.isFileURL, app.pathExtension == "app",
              let executable, executable.isFileURL else { return nil }
        let root = app.resolvingSymlinksInPath()
        let helper = root.appendingPathComponent("Contents/Helpers/KTeamPoint")
        guard helper.standardizedFileURL == executable.resolvingSymlinksInPath().standardizedFileURL else { return nil }
        return root
    }
    static var runningApp:URL? {
        guard let parent = NSRunningApplication(processIdentifier:getppid()) else { return nil }
        var count:UInt32 = 0
        _ = _NSGetExecutablePath(nil,&count)
        var path = [CChar](repeating:0,count:Int(count))
        guard count > 0, _NSGetExecutablePath(&path,&count) == 0 else { return nil }
        return owner(identifier:parent.bundleIdentifier,app:parent.bundleURL,
                     executable:URL(fileURLWithPath:String(cString:path)))
    }
}

// A drop can be rejected, cancelled, or add a disabled row. Only a successful
// permission check in this process can finish the guide as granted.
struct PermissionProgress {
    enum Step { case wait, show, hide, confirm, finish, cancel }
    private var confirmed:TimeInterval?
    private var lastSeen:TimeInterval?

    mutating func update(elapsed:TimeInterval, front:Bool, dragging:Bool, granted:Bool) -> Step {
        if dragging { return .wait }
        if let confirmed {
            if !granted { self.confirmed = nil; return .cancel }
            return elapsed - confirmed >= 0.7 || !front ? .finish : .wait
        }
        if granted {
            confirmed = elapsed
            return front ? .confirm : .finish
        }
        guard elapsed < 180 else { return .cancel }
        if front { lastSeen = elapsed; return .show }
        if let lastSeen { return elapsed - lastSeen < 30 ? .hide : .cancel }
        return elapsed < 8 ? .wait : .cancel
    }
}

final class PermissionGuide {
    let permission:PointPermission
    private let card:PermissionCard
    private let panel:KeyPanel
    private var timer:Timer?
    private var began:TimeInterval = 0
    private var progress = PermissionProgress()
    private var lastPlacement:CGRect?
    private var restartHint = false
    private let finish:(Bool) -> Void

    init(app:URL, permission:PointPermission, finish:@escaping (Bool) -> Void) {
        self.permission = permission
        self.finish = finish
        card = PermissionCard(appURL:app,permission:permission) { finish(false) }
        panel = KeyPanel(CGRect(origin:.zero,size:PermissionCard.size),overlay:false)
        panel.takesFocus = false
        panel.title = "随处问 · " + permission.title
        panel.animationBehavior = .none
        panel.contentView = card
    }

    func open() -> Bool {
        guard !card.dragging else { return true }
        guard NSWorkspace.shared.open(permission.pane) else { return false }
        if timer != nil {
            lastPlacement = nil
            return true
        }
        began = ProcessInfo.processInfo.systemUptime
        let driver = Timer(timeInterval:0.4,repeats:true) { [weak self] _ in self?.tick() }
        driver.tolerance = 0.08
        timer = driver
        RunLoop.main.add(driver,forMode:.common)
        return true
    }

    func stop() {
        timer?.invalidate()
        timer = nil
        panel.orderOut(nil)
    }

    static func placement(settings:CGRect?, visible:CGRect) -> CGRect {
        let size = PermissionCard.size
        let bounds = visible.insetBy(dx:8,dy:8)
        // Leave the switches on the right and the add button on the left exposed.
        let center = settings.map { $0.midX + min(105,$0.width * 0.15) } ?? bounds.midX
        let bottom = settings.map { $0.minY - size.height + 66 } ?? bounds.minY + 16
        let x = max(bounds.minX,min(center-size.width/2,bounds.maxX-size.width))
        let y = max(bounds.minY,min(bottom,bounds.maxY-size.height))
        return CGRect(origin:CGPoint(x:x.rounded(),y:y.rounded()),size:size)
    }

    private static func settingsFrame(_ pid:pid_t) -> CGRect? {
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID)
        for row in windows as? [[String:Any]] ?? [] {
            guard row[kCGWindowOwnerPID as String] as? pid_t == pid,
                  row[kCGWindowLayer as String] as? Int == 0,
                  let raw = row[kCGWindowBounds as String] as? NSDictionary,
                  let frame = CGRect(dictionaryRepresentation:raw), frame.width >= 420, frame.height >= 280 else { continue }
            return flipped(frame)
        }
        return nil
    }

    private func tick() {
        let elapsed = ProcessInfo.processInfo.systemUptime - began
        let front = NSWorkspace.shared.frontmostApplication
        let active = front?.bundleIdentifier == "com.apple.systempreferences"
        switch progress.update(elapsed:elapsed,front:active,dragging:card.dragging,granted:permission.granted) {
        case .wait: return
        case .hide:
            if panel.isVisible { panel.orderOut(nil) }
        case .show:
            let settings = front.flatMap { Self.settingsFrame($0.processIdentifier) }
            // Settings can become frontmost well before its first window is
            // on screen. Avoid flashing the card at the pointer's display.
            if settings == nil && (elapsed < 2 || lastPlacement != nil) { return }
            let point = settings.map { CGPoint(x:$0.midX,y:$0.midY) } ?? NSEvent.mouseLocation
            guard let screen = NSScreen.screens.first(where:{ $0.frame.contains(point) }) ?? NSScreen.main else { return }
            let frame = Self.placement(settings:settings,visible:screen.visibleFrame)
            if frame != lastPlacement {
                panel.setFrame(frame,display:true)
                lastPlacement = frame
            }
            if !panel.isVisible { panel.orderFrontRegardless() }
            if !restartHint && permission == .screenRecording && elapsed >= 18 {
                restartHint = true
                card.showRestartHint()
            }
        case .confirm:
            if panel.isVisible { card.setGranted() }
        case .finish: finish(true)
        case .cancel: finish(false)
        }
    }
    deinit { timer?.invalidate() }
}
