import AppKit

final class PermissionCard: NSView, NSDraggingSource {
    static let size = CGSize(width:352,height:174)
    let dragFrame = CGRect(x:82,y:106,width:188,height:68)
    private(set) var dragging = false
    private let appURL: URL
    private let permission: PointPermission
    private let close: () -> Void
    private let background = NSVisualEffectView()
    private let badge = NSImageView()
    private let title = NSTextField(labelWithString:"")
    private let detail = NSTextField(wrappingLabelWithString:"")
    private let reveal = NSButton()
    private var press: CGPoint?
    private var granted = false

    init(appURL:URL, permission:PointPermission, close:@escaping () -> Void) {
        self.appURL = appURL
        self.permission = permission
        self.close = close
        super.init(frame:CGRect(origin:.zero,size:Self.size))
        background.frame = CGRect(x:6,y:4,width:340,height:134)
        background.blendingMode = .behindWindow
        background.material = .popover
        background.state = .active
        background.wantsLayer = true
        background.layer?.cornerRadius = 23
        background.layer?.cornerCurve = .continuous
        background.layer?.masksToBounds = true
        background.layer?.borderWidth = 0.75
        addSubview(background)

        badge.frame = dragFrame
        badge.setAccessibilityLabel("KTeam，拖到系统设置的权限列表")
        badge.toolTip = "拖动 KTeam 到权限列表"
        addSubview(badge)
        let dismiss = NSButton(image:NSImage(systemSymbolName:"xmark.circle.fill",accessibilityDescription:"关闭")!,
                               target:self,action:#selector(dismissCard))
        dismiss.frame = CGRect(x:309,y:104,width:26,height:26)
        dismiss.symbolConfiguration = NSImage.SymbolConfiguration(pointSize:16,weight:.regular)
        dismiss.isBordered = false
        dismiss.contentTintColor = .secondaryLabelColor
        dismiss.setAccessibilityLabel("关闭权限引导")
        dismiss.toolTip = "关闭"
        addSubview(dismiss)

        title.frame = CGRect(x:16,y:83,width:320,height:21)
        title.font = .systemFont(ofSize:15,weight:.semibold)
        title.alignment = .center
        title.stringValue = "将 KTeam 拖到上方列表"
        addSubview(title)
        detail.frame = CGRect(x:16,y:43,width:320,height:36)
        detail.font = .systemFont(ofSize:12.5)
        detail.textColor = .secondaryLabelColor
        detail.alignment = .center
        let use = permission == .accessibility ? "开启辅助功能后，可点选其他应用中的文字。" :
            "开启屏幕录制后，可框选截图或在本机识别文字。"
        detail.stringValue = "已有 KTeam 时，打开旁边的开关即可。\n" + use
        addSubview(detail)

        reveal.frame = CGRect(x:112,y:14,width:128,height:24)
        reveal.title = "在访达中显示"
        reveal.image = NSImage(systemSymbolName:"folder",accessibilityDescription:nil)
        reveal.imagePosition = .imageLeading
        reveal.imageHugsTitle = true
        reveal.font = .systemFont(ofSize:12,weight:.medium)
        reveal.toolTip = "找到 KTeam 后，也可以点列表下方的「＋」添加"
        reveal.isBordered = false
        reveal.contentTintColor = .linkColor
        reveal.target = self
        reveal.action = #selector(revealApp)
        addSubview(reveal)
        updateAppearance()
    }

    required init?(coder:NSCoder) { nil }
    @objc private func dismissCard() { close() }
    @objc private func revealApp() { NSWorkspace.shared.activateFileViewerSelecting([appURL]) }

    func showRestartHint() {
        guard !granted, permission == .screenRecording else { return }
        detail.stringValue = "在屏幕录制列表中打开 KTeam 的开关。\n若开关已打开仍未生效，请重新打开 KTeam。"
    }

    func setGranted() {
        guard !granted else { return }
        granted = true
        press = nil
        title.frame.origin.y = 68
        detail.frame = CGRect(x:16,y:39,width:320,height:20)
        title.stringValue = permission == .accessibility ? "已开启辅助功能" : "已开启屏幕录制"
        detail.stringValue = permission == .accessibility ? "现在可以点选文字了" : "现在可以框选截图或在本机识别文字了"
        reveal.isHidden = true
        badge.setAccessibilityLabel("KTeam 已获得授权")
        badge.toolTip = nil
        window?.invalidateCursorRects(for:self)
        updateAppearance()
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        updateAppearance()
    }

    private func updateAppearance() {
        let dark = effectiveAppearance.bestMatch(from:[.darkAqua,.aqua]) == .darkAqua
        let ink = dark ? NSColor.white : .black
        let base = dark ? NSColor(calibratedWhite:0.16,alpha:1) : NSColor(calibratedWhite:0.97,alpha:1)
        background.layer?.backgroundColor = base.withAlphaComponent(0.76).cgColor
        background.layer?.borderColor = ink.withAlphaComponent(0.19).cgColor
        let icon = NSWorkspace.shared.icon(forFile:appURL.path)
        let granted = granted
        badge.image = NSImage(size:dragFrame.size,flipped:false) { _ in
            let shape = NSBezierPath(roundedRect:CGRect(x:7,y:8,width:174,height:46),xRadius:14,yRadius:14)
            let shadow = NSShadow()
            shadow.shadowBlurRadius = 6
            shadow.shadowOffset = CGSize(width:0,height:-2)
            shadow.shadowColor = NSColor.black.withAlphaComponent(0.18)
            NSGraphicsContext.saveGraphicsState()
            shadow.set()
            (dark ? NSColor(calibratedWhite:0.26,alpha:1) : NSColor.white).setFill()
            shape.fill()
            NSGraphicsContext.restoreGraphicsState()
            ink.withAlphaComponent(0.24).setStroke()
            shape.lineWidth = 0.75
            shape.stroke()
            icon.draw(in:CGRect(x:5,y:7,width:61,height:61))
            ("KTeam" as NSString).draw(at:CGPoint(x:70,y:21),withAttributes:[
                .font:NSFont.systemFont(ofSize:16,weight:.semibold),.foregroundColor:ink.withAlphaComponent(0.9)])
            if granted {
                NSColor.systemGreen.setStroke()
                let tick = NSBezierPath()
                tick.move(to:CGPoint(x:147,y:31))
                tick.line(to:CGPoint(x:152,y:26))
                tick.line(to:CGPoint(x:162,y:37))
                tick.lineWidth = 2.5
                tick.lineCapStyle = .round
                tick.lineJoinStyle = .round
                tick.stroke()
            } else {
                ink.withAlphaComponent(0.28).setFill()
                for x in [153,158] { for y in [24.5,29.5,34.5] {
                    NSBezierPath(ovalIn:CGRect(x:CGFloat(x),y:y,width:3,height:3)).fill()
                }}
            }
            return true
        }
    }

    override func hitTest(_ point:NSPoint) -> NSView? {
        guard let hit = super.hitTest(point) else { return nil }
        if hit is NSButton || hit.superview is NSButton { return hit }
        let local = convert(point,from:superview)
        if dragFrame.contains(local) { return granted ? hit : self }
        return background.frame.contains(local) ? self : nil
    }
    override func resetCursorRects() { if !granted { addCursorRect(dragFrame,cursor:.openHand) } }
    override var mouseDownCanMoveWindow: Bool { false }
    override func acceptsFirstMouse(for event:NSEvent?) -> Bool { true }
    override func mouseDown(with event:NSEvent) {
        guard !dragging, !granted else { return }
        if !dragFrame.contains(convert(event.locationInWindow,from:nil)) {
            window?.performDrag(with:event)
            return
        }
        press = event.locationInWindow
    }
    override func mouseUp(with event:NSEvent) { press = nil }

    func dragItem() -> NSDraggingItem {
        let item = NSDraggingItem(pasteboardWriter:appURL as NSURL)
        item.setDraggingFrame(dragFrame,contents:badge.image)
        return item
    }
    override func mouseDragged(with event:NSEvent) {
        guard let press, !granted, !dragging else { return }
        let point = event.locationInWindow
        guard hypot(point.x-press.x,point.y-press.y) >= 3 else { return }
        self.press = nil
        dragging = true
        badge.alphaValue = 0.4
        beginDraggingSession(with:[dragItem()],event:event,source:self)
    }
    func draggingSession(_ session:NSDraggingSession, sourceOperationMaskFor context:NSDraggingContext) -> NSDragOperation {
        context == .outsideApplication ? [.copy,.generic] : []
    }
    func draggingSession(_ session:NSDraggingSession, endedAt point:NSPoint, operation:NSDragOperation) {
        dragging = false
        badge.alphaValue = 1
    }
}
