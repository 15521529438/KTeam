import AppKit
import Security
import Carbon.HIToolbox

// The pipe is write-only from the desktop. A binding has to match the
// already approved capture exactly before any display request is accepted.
enum GuideCommand {
    struct Binding {
        let stamp:String, bundle:String, frame:CGRect
    }

    struct Mark {
        let text:String
        let target:CGRect?
        let pointer:Bool
    }

    case bind(Binding)
    case show(Mark)
    case hide

    static func parse(_ data:Data) -> Self? {
        guard data.count <= 4096, let row = try? JSONSerialization.jsonObject(with:data) as? [String:Any],
              let kind = row["kind"] as? String else { return nil }
        func number(_ key:String) -> CGFloat? {
            guard let n = row[key] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
                  n.doubleValue.isFinite else { return nil }
            return CGFloat(n.doubleValue)
        }
        switch kind {
        case "bind":
            guard row.count == 7, let stamp = row["stamp"] as? String, !stamp.isEmpty,
                  let bundle = row["bundle"] as? String, !bundle.isEmpty,
                  let x = number("x"), let y = number("y"), let w = number("width"), let h = number("height"),
                  w > 0, h > 0 else { return nil }
            return .bind(Binding(stamp:stamp,bundle:bundle,frame:CGRect(x:x,y:y,width:w,height:h)))
        case "hide": return row.count == 1 ? .hide : nil
        case "answer","point":
            guard let raw = row["text"] as? String, raw.utf16.count <= 160,
                  raw.range(of:"[\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F-\\x9F\\u202A-\\u202E\\u2066-\\u2069]",options:.regularExpression) == nil
            else { return nil }
            let text = raw.split(whereSeparator:{ $0.isWhitespace }).joined(separator:" ")
            guard kind == "point" || !text.isEmpty else { return nil }
            if row.count == 2 && kind == "answer" {
                return .show(Mark(text:text,target:nil,pointer:false))
            }
            guard row.count == 6, let x = number("x"), let y = number("y"), let w = number("w"), let h = number("h"),
                  x >= 0, y >= 0, w > 0, h > 0, x+w <= 1, y+h <= 1 else { return nil }
            return .show(Mark(text:text,target:CGRect(x:x,y:y,width:w,height:h),pointer:kind == "point"))
        default: return nil
        }
    }
}

struct GuideLayout {
    let anchor:CGPoint?
    let bubble:CGRect?
    let frame:CGRect
    private let approach:CGVector
    private let pointerScale:CGFloat

    // In AppKit coordinates the tip is at the upper left. Only the
    // translation depends on which side of the target has room for motion.
    private static let arrow:CGPath = {
        let path = CGMutablePath()
        path.move(to:.zero)
        for (x,y) in [(1,-36),(10,-28),(18,-44),(25,-41),(17,-25),(31,-24)] {
            path.addLine(to:CGPoint(x:x,y:y))
        }
        path.closeSubpath()
        return path
    }()
    private static let arrowSize = arrow.boundingBoxOfPath.size

    func pointerPath(progress:CGFloat) -> CGPath? {
        guard let anchor, pointerScale > 0 else { return nil }
        let shift = pow(1-progress,3)
        var transform = CGAffineTransform(translationX:anchor.x+approach.dx*shift,
                                         y:anchor.y+approach.dy*shift).scaledBy(x:pointerScale,y:pointerScale)
        return Self.arrow.copy(using:&transform)
    }

    // CG window and model coordinates start at the top left. AppKit's
    // origin is the bottom left of the primary display, even on other screens.
    static func flipped(_ rect:CGRect,height:CGFloat) -> CGRect {
        CGRect(x:rect.minX,y:height-rect.maxY,width:rect.width,height:rect.height)
    }

    static func anchor(_ mark:GuideCommand.Mark,window:CGRect) -> CGPoint? {
        guard let box = mark.target else { return nil }
        var tip = CGPoint(x:window.minX+window.width*box.midX,y:window.maxY-window.height*box.midY)
        if mark.pointer {
            // Keep the tip inside the central half of an edge button before shrinking the arrow.
            tip.x -= min(window.width*box.width/4,max(0,arrowSize.width+2-(window.maxX-tip.x)))
            tip.y += min(window.height*box.height/4,max(0,arrowSize.height+2-(tip.y-window.minY)))
        }
        return tip
    }

    static func visible(_ window:CGRect,anchor:CGPoint?,screens:[CGRect]) -> CGRect? {
        screens.map { $0.intersection(window) }.filter { rect in
            !rect.isEmpty && (anchor.map { rect.contains($0) } ?? true)
        }.max { $0.width*$0.height < $1.width*$1.height }
    }

    init?(anchor:CGPoint?,pointer:Bool,size:CGSize,visible:CGRect) {
        guard visible.width >= 84, visible.height >= 58, !pointer || anchor != nil,
              anchor.map({ visible.contains($0) }) ?? true else { return nil }
        self.anchor = anchor
        let a = anchor ?? CGPoint(x:visible.midX,y:visible.midY)
        let sx:CGFloat = a.x+(pointer ? Self.arrowSize.width+52 : 40) <= visible.maxX ? 1 : -1
        let sy:CGFloat = a.y-(pointer ? Self.arrowSize.height+52 : 47) >= visible.minY ? -1 : 1
        var extent = anchor == nil ? CGRect.null : CGRect(x:a.x-12,y:a.y-12,width:24,height:24)
        if pointer {
            let size = Self.arrowSize
            let scale = min(1,(visible.maxX-a.x)/(size.width+2),(a.y-visible.minY)/(size.height+2))
            guard scale > 0 else { return nil }
            pointerScale = scale
            let body = CGRect(x:a.x,y:a.y-size.height*scale,width:size.width*scale,height:size.height*scale)
            let dx = sx > 0 ? visible.maxX-body.maxX : body.minX-visible.minX
            let dy = sy > 0 ? visible.maxY-body.maxY : body.minY-visible.minY
            let travel = max(0,min(48,dx-4,dy-4))
            approach = CGVector(dx:sx*travel,dy:sy*travel)
            extent = extent.union(body).union(body.offsetBy(dx:approach.dx,dy:approach.dy))
        } else {
            pointerScale = 0
            approach = .zero
        }
        if size == .zero { bubble = nil }
        else {
            let safe = visible.insetBy(dx:8,dy:8)
            guard size.width <= safe.width, size.height <= safe.height else { return nil }
            let x = min(safe.maxX-size.width,max(safe.minX,a.x-size.width/2))
            let y = min(safe.maxY-size.height,max(safe.minY,a.y-size.height/2))
            let above = CGRect(x:x,y:a.y+36,width:size.width,height:size.height)
            let below = CGRect(x:x,y:a.y-36-size.height,width:size.width,height:size.height)
            let ahead = sy < 0 ? extent.minY-10-size.height : extent.maxY+10
            let opposite = min(safe.maxX-size.width,max(safe.minX,x-sx*82))
            let options = (sy < 0 ? [above,below] : [below,above]) + [
                CGRect(x:opposite,y:ahead,width:size.width,height:size.height),
                CGRect(x:a.x+48,y:y,width:size.width,height:size.height),
                CGRect(x:a.x-48-size.width,y:y,width:size.width,height:size.height)]
            let dock = CGRect(x:x,y:safe.maxY-size.height-min(54,safe.height-size.height),
                              width:size.width,height:size.height)
            guard let fit = anchor == nil ? dock : options.first(where:{ safe.contains($0) && !$0.intersects(extent) }) else { return nil }
            bubble = fit
            extent = extent.union(fit)
        }
        guard !extent.isNull else { return nil }
        frame = extent.insetBy(dx:-10,dy:-10).integral.intersection(visible)
    }
}

private final class GuidePanel:NSPanel {
    override var canBecomeKey:Bool { false }
    override var canBecomeMain:Bool { false }
    override func constrainFrameRect(_ frameRect:NSRect,to screen:NSScreen?) -> NSRect { frameRect }
}

private final class GuideView:NSView {
    private static let accent = NSColor(srgbRed:0.015,green:0.70,blue:0.78,alpha:1)
    private let layout:GuideLayout
    private let label:NSAttributedString
    private let pointer:Bool
    var progress:CGFloat = 1 { didSet { needsDisplay = true } }

    init?(mark:GuideCommand.Mark,window:CGRect,visible:CGRect) {
        pointer = mark.pointer
        let style = NSMutableParagraphStyle()
        style.alignment = .center
        style.lineSpacing = 4
        style.lineBreakMode = .byCharWrapping
        label = NSAttributedString(string:mark.text,attributes:[
            .font:NSFont.systemFont(ofSize:16,weight:.medium),.foregroundColor:NSColor(white:0.09,alpha:1),.paragraphStyle:style])
        let line = min(450,visible.width-50)
        guard line > 0 else { return nil }
        let measured = label.boundingRect(with:CGSize(width:line,height:1000),options:[.usesLineFragmentOrigin,.usesFontLeading])
        let size = mark.text.isEmpty ? CGSize.zero :
            CGSize(width:min(line,ceil(measured.width)+2)+32,height:min(68,ceil(measured.height))+22)
        guard let placement = GuideLayout(anchor:GuideLayout.anchor(mark,window:window),
                                         pointer:mark.pointer,size:size,visible:visible) else { return nil }
        layout = placement
        super.init(frame:CGRect(origin:.zero,size:placement.frame.size))
    }

    required init?(coder:NSCoder) { nil }
    var placement:CGRect { layout.frame }

    override func draw(_ dirtyRect:NSRect) {
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        context.saveGState()
        defer { context.restoreGState() }
        context.translateBy(x:-layout.frame.minX,y:-layout.frame.minY)
        let cyan = Self.accent.cgColor
        if let box = layout.bubble {
            if let a = layout.anchor {
                context.move(to:a)
                context.addLine(to:CGPoint(x:box.midX,y:box.midY))
                context.setLineWidth(1.7)
                context.setStrokeColor(cyan)
                context.strokePath()
            }
            let radius = min(23,box.height/2)
            let pill = CGPath(roundedRect:box,cornerWidth:radius,cornerHeight:radius,transform:nil)
            context.saveGState()
            context.setShadow(offset:CGSize(width:0,height:-2),blur:8,color:NSColor(white:0,alpha:0.24).cgColor)
            context.setFillColor(NSColor.white.cgColor)
            context.addPath(pill)
            context.fillPath()
            context.restoreGState()
            context.setStrokeColor(NSColor(white:0,alpha:0.10).cgColor)
            context.setLineWidth(0.7)
            context.addPath(pill)
            context.strokePath()
            label.draw(with:box.insetBy(dx:15,dy:10),
                       options:[.usesLineFragmentOrigin,.usesFontLeading,.truncatesLastVisibleLine])
        }
        guard let a = layout.anchor else { return }
        let radius:CGFloat = pointer ? 8 : 4
        let dot = CGRect(x:a.x-radius,y:a.y-radius,width:2*radius,height:2*radius)
        if layout.bubble != nil {
            context.setLineWidth(pointer ? 5 : 3)
            context.setStrokeColor(NSColor.white.cgColor)
            context.strokeEllipse(in:dot)
            if pointer {
                context.setStrokeColor(cyan)
                context.setLineWidth(2.5)
                context.strokeEllipse(in:dot)
            }
        }
        if let path = layout.pointerPath(progress:progress) {
            context.setShadow(offset:CGSize(width:0,height:1),blur:3,color:NSColor(white:0,alpha:0.42).cgColor)
            context.addPath(path)
            context.setFillColor(NSColor(white:0.07,alpha:1).cgColor)
            context.setLineJoin(.round)
            context.setLineWidth(2.6)
            context.setStrokeColor(NSColor.white.cgColor)
            context.drawPath(using:.fillStroke)
        } else {
            context.setFillColor(cyan)
            context.fillEllipse(in:dot)
        }
    }
}

enum GuideVisibility {
    // The signed driver's cursor is drawn on an otherwise transparent
    // full-display surface. Do not mistake this for an application window.
    private static func cursorSurface(_ pid:pid_t,_ frame:CGRect) -> Bool {
        guard NSRunningApplication(processIdentifier:pid)?.bundleIdentifier == "com.trycua.driver",
              let primary = NSScreen.screens.first,
              NSScreen.screens.contains(where:{ GuideLayout.flipped($0.frame,height:primary.frame.maxY) == frame })
        else { return false }
        let policy = #"identifier "com.trycua.driver" and anchor apple generic and certificate leaf[subject.OU] = "YCK386LBJ7""#
        let flags = SecCSFlags(rawValue:0)
        var requirement:SecRequirement?, guest:SecCode?
        guard SecRequirementCreateWithString(policy as CFString,flags,&requirement) == errSecSuccess, let requirement,
              SecCodeCopyGuestWithAttributes(nil,[kSecGuestAttributePid:pid] as CFDictionary,flags,&guest) == errSecSuccess,
              let guest else { return false }
        return SecCodeCheckValidity(guest,flags,requirement) == errSecSuccess
    }

    // Entries are front-to-back. An unrelated overlay anywhere over the
    // guide, or a different front window of this app, invalidates the mark.
    static func clear(_ rows:[[String:Any]],pid:pid_t,id:CGWindowID,original:CGRect,title:String,
                      coverage:CGRect,helper:pid_t,
                      isCursor:(pid_t,CGRect)->Bool = cursorSurface,
                      isDock:(pid_t)->Bool = { NSRunningApplication(processIdentifier:$0)?.bundleIdentifier == "com.apple.dock" }) -> Bool {
        for row in rows {
            guard let owner = row[kCGWindowOwnerPID as String] as? pid_t,
                  let layer = row[kCGWindowLayer as String] as? Int,
                  let number = row[kCGWindowNumber as String] as? CGWindowID,
                  let alpha = row[kCGWindowAlpha as String] as? Double else { return false }
            if owner == helper || layer < 0 || alpha <= 0 { continue }
            guard let bounds = row[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation:bounds) else { return false }
            if number == id {
                return owner == pid && layer == 0 && alpha > 0.99 && original == rect &&
                    (row[kCGWindowName as String] as? String ?? "") == title &&
                    row[kCGWindowSharingState as String] as? Int == 1
            }
            // The system Dock can own a transparent display-sized backing
            // window. Placement is already clipped to NSScreen.visibleFrame.
            // Ignore only that system surface, never another app or a Dock menu.
            if layer == CGWindowLevelForKey(.dockWindow),
               row[kCGWindowName as String] as? String == "Dock", isDock(owner) { continue }
            // The live capture indicator is a tiny same-owner layer-zero
            // surface. Use the picker’s ordinary-window size floor; even
            // a tiny indicator must still suppress a mark it intersects.
            if layer == 0 && owner != pid && row[kCGWindowName as String] as? String == "" &&
                isCursor(owner,rect) { continue }
            let ordinary = layer == 0 && rect.width >= 100 && rect.height >= 64
            if (owner == pid && ordinary) || rect.intersects(coverage) { return false }
        }
        return false
    }
}

final class AssistGuide:NSObject,NSApplicationDelegate {
    private let pid:pid_t, id:CGWindowID
    private var owner:NSDictionary?
    private var target:CGRect = .zero
    private var title = ""
    private var hadAccessibility = false
    private var panel:GuidePanel?
    private var motion:Timer?
    private var deadline:TimeInterval = 0
    private var checked:TimeInterval = 0
    private var now:TimeInterval { ProcessInfo.processInfo.systemUptime }

    private init(pid:pid_t,id:CGWindowID) {
        self.pid = pid
        self.id = id
    }

    static func run(_ arguments:[String]) -> Never {
        guard arguments.count == 2, let pid = pid_t(arguments[0]), pid > 0,
              let id = CGWindowID(arguments[1]), id > 0 else { exit(1) }
        let guide = AssistGuide(pid:pid,id:id)
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        app.delegate = guide
        withExtendedLifetime(guide) { app.run() }
        exit(0)
    }

    func applicationDidFinishLaunching(_ notification:Notification) {
        let center = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.activeSpaceDidChangeNotification, NSWorkspace.screensDidSleepNotification,
                     NSWorkspace.willSleepNotification, NSWorkspace.sessionDidResignActiveNotification] {
            center.addObserver(self,selector:#selector(invalidated(_:)),name:name,object:nil)
        }
        center.addObserver(self,selector:#selector(deactivated(_:)),name:NSWorkspace.didDeactivateApplicationNotification,object:nil)
        NotificationCenter.default.addObserver(self,selector:#selector(invalidated(_:)),
                                               name:NSApplication.didChangeScreenParametersNotification,object:nil)
        deadline = now+5
        let timer = Timer(timeInterval:0.07,repeats:true) { [weak self] _ in self?.tick() }
        RunLoop.main.add(timer,forMode:.common)
        DispatchQueue.global(qos:.userInitiated).async {
            var bytes = [CChar](repeating:0,count:4098)
            while fgets(&bytes,4098,stdin) != nil {
                let length = strlen(bytes)
                guard length > 0, bytes[length-1] == 10,
                      let event = GuideCommand.parse(Data(bytes:bytes,count:length-1)) else { break }
                DispatchQueue.main.sync { self.handle(event) }
            }
            DispatchQueue.main.async { self.stop() }
        }
    }

    @objc private func deactivated(_ notification:Notification) {
        let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
        if app?.processIdentifier == pid { stop() }
    }

    @objc private func invalidated(_ notification:Notification) { stop() }

    private func stop() {
        hide()
        exit(0)
    }

    private func hide() {
        motion?.invalidate()
        motion = nil
        panel?.orderOut(nil)
        panel = nil
        deadline = now+20
    }

    private func valid(coverage:CGRect,full:Bool) -> Bool {
        guard let owner, !IsSecureEventInputEnabled(), CGPreflightScreenCaptureAccess(),
              !hadAccessibility || AXIsProcessTrusted(),
              NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return false }
        if full {
            guard let row = AssistCapture.streamTarget(pid:pid,id:id), owner.isEqual(to:row) else { return false }
            checked = now
        }
        guard let screen = NSScreen.screens.first,
              let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]]
        else { return false }
        return GuideVisibility.clear(rows,pid:pid,id:id,original:target,title:title,
            coverage:GuideLayout.flipped(coverage,height:screen.frame.maxY),helper:getpid())
    }

    private func tick() {
        guard now < deadline else {
            if panel == nil { stop() } else { hide() }
            return
        }
        guard owner != nil else { return }
        if !valid(coverage:panel?.frame ?? .null,full:now-checked >= 0.5) { stop() }
    }

    private func handle(_ event:GuideCommand) {
        switch event {
        case let .bind(binding):
            guard owner == nil, NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
                  let row = AssistCapture.streamTarget(pid:pid,id:id),
                  row["stamp"] as? String == binding.stamp, row["bundle"] as? String == binding.bundle,
                  row["x"] as? CGFloat == binding.frame.minX, row["y"] as? CGFloat == binding.frame.minY,
                  row["width"] as? CGFloat == binding.frame.width, row["height"] as? CGFloat == binding.frame.height,
                  let title = row["title"] as? String else { stop(); return }
            self.title = title
            target = binding.frame
            owner = row as NSDictionary
            hadAccessibility = AXIsProcessTrusted()
            checked = now
            deadline = now+20
        case .hide:
            guard owner != nil else { stop(); return }
            hide()
        case let .show(mark):
            guard owner != nil, let primary = NSScreen.screens.first else { stop(); return }
            hide()
            let window = GuideLayout.flipped(target,height:primary.frame.maxY)
            guard let visible = GuideLayout.visible(window,anchor:GuideLayout.anchor(mark,window:window),
                                                     screens:NSScreen.screens.map(\.visibleFrame)),
                  let view = GuideView(mark:mark,window:window,visible:visible),
                  valid(coverage:view.placement,full:true) else { stop(); return }
            let overlay = GuidePanel(contentRect:view.placement,styleMask:[.borderless,.nonactivatingPanel],
                                     backing:.buffered,defer:false)
            overlay.collectionBehavior = [.transient,.ignoresCycle,.fullScreenAuxiliary]
            overlay.isOpaque = false
            overlay.backgroundColor = .clear
            overlay.hasShadow = false
            overlay.ignoresMouseEvents = true
            overlay.isMovable = false
            overlay.hidesOnDeactivate = false
            overlay.animationBehavior = .none
            overlay.level = .floating
            overlay.contentView = view
            guard overlay.frame == view.placement, valid(coverage:overlay.frame,full:false) else { stop(); return }
            panel = overlay
            if mark.pointer && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
                view.progress = 0
                let began = now
                let timer = Timer(timeInterval:1.0/60,repeats:true) { [weak view] timer in
                    guard let view else { timer.invalidate();return }
                    view.progress = min(1,(ProcessInfo.processInfo.systemUptime-began)/0.19)
                    if view.progress >= 1 { timer.invalidate() }
                }
                motion = timer
                RunLoop.main.add(timer,forMode:.common)
            }
            deadline = now+(mark.pointer ? 5 : 10)
            overlay.orderFrontRegardless()
        }
    }
}
