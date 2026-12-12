import AppKit
import ApplicationServices
import ImageIO
import QuartzCore

let jade = NSColor(srgbRed: 36/255, green: 99/255, blue: 75/255, alpha: 1)
enum QuoteSource { case text, message, recognized }
struct Selection {
    var app = ""
    var quote = ""
    var source: QuoteSource = .text
    var png: Data?
    var needsAccessibility = false
    var warning = ""
    var appIcon: NSImage?
    var isCard = false
    var hasContent: Bool { png != nil || !quote.isEmpty }
}

func pointMonogram(_ text:String,index:Int) -> String {
    let name = text.prefix(64).split(whereSeparator:\.isNewline).first ?? ""
    let words = name.split { !$0.isLetter && !$0.isNumber }
    guard let first = words.first else { return String(index) }
    if first.first?.isASCII == true && words.count > 1 {
        return String(words.prefix(2).compactMap(\.first)).uppercased()
    }
    return String(first.prefix(2)).uppercased()
}

// Only a deliberate drag has pixels. Use a local monogram for a text quote,
// including a listing selected through Accessibility. History owns a small
// bitmap, never a drawing closure over an attachment or the original quote.
func pointThumbnail(_ selection:Selection, index:Int) -> NSImage {
    let size = CGSize(width:80,height:80)
    let rect = CGRect(origin:.zero,size:size)
    let result = NSImage(size:size)
    result.lockFocus()
    defer { result.unlockFocus() }
    if let png = selection.png, let source = CGImageSourceCreateWithData(png as CFData,nil),
       let bitmap = CGImageSourceCreateThumbnailAtIndex(source,0,[
           kCGImageSourceCreateThumbnailFromImageAlways:true,
           kCGImageSourceThumbnailMaxPixelSize:192
       ] as CFDictionary) {
        let image = NSImage(cgImage:bitmap,size:.zero)
        let side = min(image.size.width,image.size.height)
        let crop = CGRect(x:(image.size.width-side)/2,y:(image.size.height-side)/2,width:side,height:side)
        NSColor.white.setFill()
        rect.fill()
        image.draw(in:rect,from:crop,operation:.sourceOver,fraction:1)
    } else {
        let hues: [CGFloat] = [0.43,0.56,0.075,0.73,0.93,0.49]
        let hue = hues[max(0,index-1) % hues.count]
        let light = NSColor(calibratedHue:hue,saturation:0.52,brightness:0.74,alpha:1)
        let dark = NSColor(calibratedHue:hue,saturation:0.69,brightness:0.42,alpha:1)
        NSGradient(starting:dark,ending:light)?.draw(in:rect,angle:65)
        let title = pointMonogram(selection.quote,index:index)
        let label = NSAttributedString(string:title,attributes:[
            .font:NSFont.systemFont(ofSize:title.count > 1 ? 27 : 40,weight:.bold),
            .foregroundColor:NSColor.white
        ])
        label.draw(at:CGPoint(x:round(rect.midX-label.size().width/2),y:round(rect.midY-label.size().height/2)))
    }
    return result
}

final class KeyPanel: NSPanel {
    var takesFocus = true
    override var canBecomeKey: Bool { takesFocus }
    override var canBecomeMain: Bool { false }
    override func cancelOperation(_ sender: Any?) { NSApp.terminate(nil) }
    init(_ rect: NSRect, overlay: Bool) {
        super.init(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isOpaque = false
        backgroundColor = .clear
        hasShadow = !overlay
        // Stage the input panel above the picker but below system menus.
        level = .floating
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        hidesOnDeactivate = false
        isReleasedWhenClosed = false
        acceptsMouseMovedEvents = overlay
        isMovableByWindowBackground = !overlay
    }
}

// Quartz and AX share a top-left origin on the primary display, even when
// the menu bar or the pointer is on another screen.
func flipped(_ rect: CGRect) -> CGRect {
    CGRect(x: rect.minX, y: (NSScreen.screens.first?.frame.maxY ?? 0) - rect.maxY,
           width: rect.width, height: rect.height)
}

struct Target {
    let frame: CGRect
    let app: String
    let quote: String
    let secure: Bool
    var source: QuoteSource = .text
    var appIcon: NSImage?
    var windowID: CGWindowID?
    var isCard = false
    var selection: Selection {
        Selection(app:app,quote:quote,source:source,appIcon:appIcon,isCard:isCard)
    }
}

func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
    return value
}

// Only quote a visible line directly under the pointer. An editor's AXValue
// may be the entire document, even when just one line is on screen.
private func lineAt(_ point: CGPoint, in element: AXUIElement, frame: CGRect) -> (String,CGRect)? {
    func value(_ key: String, _ parameter: CFTypeRef) -> CFTypeRef? {
        var raw: CFTypeRef?
        guard AXUIElementCopyParameterizedAttributeValue(element,key as CFString,parameter,&raw) == .success else { return nil }
        return raw
    }
    var position = point, index = CFRange(), line = CFRange(), box = CGRect.zero
    guard let parameter = AXValueCreate(.cgPoint,&position),
          let range = value(kAXRangeForPositionParameterizedAttribute,parameter), CFGetTypeID(range) == AXValueGetTypeID(),
          AXValueGetValue(range as! AXValue,.cfRange,&index), index.location >= 0,
          let row = value(kAXLineForIndexParameterizedAttribute,NSNumber(value:index.location)),
          let span = value(kAXRangeForLineParameterizedAttribute,row), CFGetTypeID(span) == AXValueGetTypeID(),
          AXValueGetValue(span as! AXValue,.cfRange,&line), (1...2048).contains(line.length),
          let bounds = value(kAXBoundsForRangeParameterizedAttribute,span), CFGetTypeID(bounds) == AXValueGetTypeID(),
          AXValueGetValue(bounds as! AXValue,.cgRect,&box), box.contains(point), frame.insetBy(dx:-2,dy:-2).contains(box),
          let text = value(kAXStringForRangeParameterizedAttribute,span) as? String else { return nil }
    return (text,box)
}

func boundsOf(_ element: AXUIElement) -> CGRect? {
    var origin = CGPoint.zero, size = CGSize.zero
    guard let p = attribute(element,kAXPositionAttribute), CFGetTypeID(p) == AXValueGetTypeID(),
          let s = attribute(element,kAXSizeAttribute), CFGetTypeID(s) == AXValueGetTypeID(),
          AXValueGetValue(p as! AXValue,.cgPoint,&origin), AXValueGetValue(s as! AXValue,.cgSize,&size),
          size.width >= 3, size.height >= 3 else { return nil }
    return CGRect(origin:origin,size:size)
}

func protectedField(_ element: AXUIElement) -> Bool {
    attribute(element,kAXSubroleAttribute) as? String == "AXSecureTextField" ||
        attribute(element,"AXProtectedContent") as? Bool == true
}

// Prefer the pointed leaf. Group labels are useful for calendar entries,
// table cells and icon buttons, but never serialize a whole window or editor.
func labelOf(_ element: AXUIElement, role: String) -> String? {
    let keys = ["AXButton","AXCheckBox","AXRadioButton","AXMenuItem","AXPopUpButton"].contains(role)
        ? [kAXTitleAttribute,kAXDescriptionAttribute,kAXValueAttribute]
        : [kAXValueAttribute,kAXTitleAttribute,kAXDescriptionAttribute]
    for key in keys {
        let value = attribute(element,key)
        var label = (value as? String)?.trimmingCharacters(in:.whitespacesAndNewlines) ?? ""
        if label.isEmpty, ["AXCell","AXSlider","AXValueIndicator"].contains(role),
           let number = value as? NSNumber { label = number.stringValue }
        if !label.isEmpty { return label.utf16.count <= 12000 ? label : nil }
    }
    return nil
}

func hit(_ point: CGPoint, pid: pid_t, app: String, bundle:String, viewport:CGRect) -> Target? {
    let application = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(application, 0.16)
    var element: AXUIElement?
    AXUIElementCopyElementAtPosition(application, Float(point.x), Float(point.y), &element)
    let deadline = ProcessInfo.processInfo.systemUptime + 0.35
    let containers = ["AXGroup","AXRow","AXCell","AXHeading","AXLink","AXListItem"]
    let labels = ["AXStaticText","AXButton","AXMenuItem","AXImage","AXCheckBox","AXRadioButton",
                  "AXPopUpButton","AXMenuButton","AXTab","AXSlider","AXValueIndicator","AXDisclosureTriangle"]
    var candidates: [PointNode] = []
    let leaf = element
    let firstRole = leaf.flatMap { attribute($0,kAXRoleAttribute) as? String }
    var inWebView = false
    // Check ancestors for protected fields before asking for any text.
    for _ in 0..<16 {
        guard let item = element, ProcessInfo.processInfo.systemUptime < deadline else { break }
        AXUIElementSetMessagingTimeout(item, 0.12)
        let role = attribute(item,kAXRoleAttribute) as? String ?? ""
        if protectedField(item) {
            return Target(frame:boundsOf(item) ?? CGRect(origin:point,size:CGSize(width:1,height:1)),app:app,quote:"",secure:true)
        }
        if role == "AXWebArea" { inWebView = true }
        if ["AXWindow","AXApplication","AXWebArea","AXScrollArea","AXSplitGroup","AXTable"].contains(role) { break }
        if let box = boundsOf(item), box.contains(point) {
            if ["AXTextField","AXTextArea","AXComboBox"].contains(role) {
                var raw: CFTypeRef?
                var selected = CGRect.zero, span = CFRange()
                if let range = attribute(item,kAXSelectedTextRangeAttribute), CFGetTypeID(range) == AXValueGetTypeID(),
                   AXValueGetValue(range as! AXValue,.cfRange,&span), (1...12000).contains(span.length),
                   AXUIElementCopyParameterizedAttributeValue(item,kAXBoundsForRangeParameterizedAttribute as CFString,range,&raw) == .success,
                   let raw, CFGetTypeID(raw) == AXValueGetTypeID(), AXValueGetValue(raw as! AXValue,.cgRect,&selected),
                   selected.contains(point), box.insetBy(dx:-2,dy:-2).contains(selected),
                   let quote = attribute(item,kAXSelectedTextAttribute) as? String, !quote.isEmpty, quote.utf16.count <= 12000 {
                    return Target(frame:selected,app:app,quote:quote,secure:false)
                }
                guard let (line,rect) = lineAt(point,in:item,frame:box) else { return nil }
                let text = line.trimmingCharacters(in:.whitespacesAndNewlines)
                return text.isEmpty ? nil : Target(frame:rect,app:app,quote:text,secure:false)
            }
            if labels.contains(role) || containers.contains(role) || role == "AXList" {
                candidates.append(PointNode(element:item,role:role,frame:box))
            }
        }
        guard let parent = attribute(item,kAXParentAttribute), CFGetTypeID(parent) == AXUIElementGetTypeID() else { break }
        element = (parent as! AXUIElement)
    }
    if let message = messageTarget(candidates,bundle:bundle,app:app,point:point,viewport:viewport,deadline:deadline) {
        return message
    }
    if bundle == "com.yzj.cloudhub.mac", let chat = focusedChat(application,point:point,viewport:viewport),
       let message = webTarget(in:chat,point:point,app:app,bundle:bundle,viewport:viewport,deadline:deadline,chatOnly:true) {
        return message
    }
    if inWebView, let firstRole, firstRole == candidates.first?.role,
       let card = listingTarget(candidates,bundle:bundle,app:app,point:point,viewport:viewport,deadline:deadline) {
        return card
    }
    for candidate in candidates.prefix(6) {
        let (item,role,frame) = (candidate.element,candidate.role,candidate.frame)
        if role == "AXList" { continue }
        guard ProcessInfo.processInfo.systemUptime < deadline else { break }
        if containers.contains(role) && (frame.height > 320 || frame.width > 1450) { continue }
        if let text = labelOf(item,role:role) {
            return Target(frame:frame,app:app,quote:text,secure:false)
        }
        guard containers.contains(role), let children = boundedChildren(item,limit:24) else { continue }
        // A click on the padding of a named cell or link belongs to that object.
        // Never collect a row of neighbours or traverse unrelated groups.
        let singleLabel = children.count == 1 && ["AXCell","AXLink","AXHeading"].contains(role)
        for child in children {
            guard ProcessInfo.processInfo.systemUptime < deadline else { return nil }
            guard let rect = boundsOf(child), rect.contains(point) || (singleLabel && frame.contains(rect)),
                  !protectedField(child), let kind = attribute(child,kAXRoleAttribute) as? String,
                  labels.contains(kind), let text = labelOf(child,role:kind) else { continue }
            return Target(frame:singleLabel ? frame : rect,app:app,quote:text,secure:false)
        }
    }
    if let leaf, let firstRole {
        var root:AXUIElement?
        if ["AXWindow","AXScrollArea"].contains(firstRole) { root = leaf }
        else if firstRole == "AXUnknown", let window = attribute(leaf,kAXWindowAttribute), CFGetTypeID(window) == AXUIElementGetTypeID() {
            root = (window as! AXUIElement)
        } else if inWebView { root = leaf }
        if let root {
            return webTarget(in:root,point:point,app:app,bundle:bundle,viewport:viewport,deadline:deadline,insideWeb:inWebView)
        }
    }
    return nil
}

// A native cursor stays locked to the pointer even while another app is
// responding to accessibility queries. The hotspot is always the arrow tip.
enum PointCursor {
    static let pick = arrow(label:"KTeam")
    static let pressed = arrow(label:nil)
    static let add = arrow(label:"＋ 添加")
    static let remove = arrow(label:"− 移除")
    private static func arrow(label:String?) -> NSCursor {
        let size = label == nil ? NSSize(width:26,height:26) : NSSize(width:73,height:43)
        let image = NSImage(size:size,flipped:true) { _ in
            let shadow = NSShadow()
            shadow.shadowColor = NSColor.black.withAlphaComponent(0.24)
            shadow.shadowBlurRadius = 2
            shadow.shadowOffset = NSSize(width:0,height:-1)
            let tip = NSBezierPath()
            tip.move(to:NSPoint(x:4,y:4))
            tip.line(to:NSPoint(x:21,y:9))
            tip.curve(to:NSPoint(x:21,y:11),controlPoint1:NSPoint(x:22.5,y:9.5),controlPoint2:NSPoint(x:22.5,y:10.5))
            tip.line(to:NSPoint(x:13,y:13))
            tip.line(to:NSPoint(x:11,y:21))
            tip.curve(to:NSPoint(x:9,y:21),controlPoint1:NSPoint(x:10.5,y:22.5),controlPoint2:NSPoint(x:9.5,y:22.5))
            tip.close()
            NSGraphicsContext.saveGraphicsState()
            shadow.set()
            tip.lineJoinStyle = .round
            tip.lineWidth = 2.5
            NSColor.white.setStroke()
            tip.stroke()
            NSGraphicsContext.restoreGraphicsState()
            jade.setFill()
            tip.fill()
            if let label {
                let badge = NSBezierPath(roundedRect:NSRect(x:17,y:20,width:51,height:19),xRadius:9.5,yRadius:9.5)
                NSGraphicsContext.saveGraphicsState()
                shadow.set()
                badge.fill()
                NSGraphicsContext.restoreGraphicsState()
                NSColor.white.withAlphaComponent(0.78).setStroke()
                badge.lineWidth = 1
                badge.stroke()
                let title = NSAttributedString(string:label,attributes:[.font:NSFont.systemFont(ofSize:11,weight:.semibold),.foregroundColor:NSColor.white])
                let text = title.size()
                title.draw(at:NSPoint(x:round(42.5-text.width/2),y:round(29.5-text.height/2)))
            }
            return true
        }
        return NSCursor(image:image,hotSpot:NSPoint(x:4,y:4))
    }
    static let crop: NSCursor = {
        let image = NSImage(size:NSSize(width:30,height:30),flipped:true) { _ in
            let cross = NSBezierPath()
            for delta:CGFloat in [-1,1] {
                cross.move(to:NSPoint(x:15+delta*4,y:15))
                cross.line(to:NSPoint(x:15+delta*12,y:15))
                cross.move(to:NSPoint(x:15,y:15+delta*4))
                cross.line(to:NSPoint(x:15,y:15+delta*12))
            }
            cross.lineCapStyle = .round
            NSColor.white.setStroke()
            cross.lineWidth = 4
            cross.stroke()
            jade.setStroke()
            cross.lineWidth = 2
            cross.stroke()
            return true
        }
        return NSCursor(image:image,hotSpot:NSPoint(x:15,y:15))
    }()
}

// Hover and pinned marks share a surface below the composer.
// Keep the label separate so that it never stretches with the outline.
final class PointMark: NSView {
    private let outline = CALayer()
    private let badgeLayer = CALayer()
    private let check = CALayer()
    private static let checkIcon = NSImage(size:NSSize(width:22,height:22),flipped:false) { _ in
        let circle = NSBezierPath(ovalIn:CGRect(x:1,y:1,width:20,height:20))
        jade.setFill()
        circle.fill()
        NSColor.white.setStroke()
        circle.lineWidth = 1.7
        circle.stroke()
        let tick = NSBezierPath()
        tick.move(to:CGPoint(x:6.8,y:11))
        tick.line(to:CGPoint(x:10,y:7.8))
        tick.line(to:CGPoint(x:15.4,y:14))
        tick.lineWidth = 2.1
        tick.lineCapStyle = .round
        tick.lineJoinStyle = .round
        tick.stroke()
        return true
    }
    override init(frame: NSRect) {
        super.init(frame:frame)
        wantsLayer = true
        for part in [outline,badgeLayer,check] {
            part.anchorPoint = .zero
            part.opacity = 0
            part.shadowColor = NSColor.black.cgColor
            part.shadowOffset = CGSize(width:0,height:-2)
            part.shadowRadius = 5
            layer?.addSublayer(part)
        }
        outline.cornerRadius = 4
        outline.shadowOpacity = 0.10
        outline.borderWidth = 1
        badgeLayer.cornerRadius = 10
        badgeLayer.shadowOpacity = 0.18
        check.shadowOpacity = 0.23
        check.shadowRadius = 2
        check.contentsScale = 2
        check.contents = Self.checkIcon.layerContents(forContentsScale:2)
    }
    required init?(coder: NSCoder) { nil }
    override func hitTest(_ point:NSPoint) -> NSView? { nil }

    private func badge(_ selection:Selection, dark:Bool) -> NSImage {
        let ink = dark ? NSColor.white : NSColor.black
        let style = NSMutableParagraphStyle()
        style.lineBreakMode = .byTruncatingTail
        func text(_ value:String, weight:NSFont.Weight, alpha:CGFloat) -> NSAttributedString {
            NSAttributedString(string:value,attributes:[.font:NSFont.systemFont(ofSize:12,weight:weight),
                .foregroundColor:ink.withAlphaComponent(alpha),.paragraphStyle:style])
        }
        let title = text(selection.app.isEmpty ? (selection.png == nil ? "文字" : "区域截图") : selection.app,
                         weight:.semibold,alpha:0.91)
        let excerpt = selection.quote.prefix(64).split(whereSeparator: { $0.isWhitespace }).joined(separator:" ")
        let preview = text(excerpt,weight:.regular,alpha:0.65)
        let titleWidth = min(104,ceil(title.size().width))
        let textWidth = min(148,ceil(preview.size().width))
        let size = NSSize(width:30+titleWidth+(textWidth > 0 ? 5+textWidth : 0)+10,height:28)
        let icon = selection.appIcon ?? NSImage(systemSymbolName:selection.png == nil ? "text.quote" : "photo",accessibilityDescription:nil)
        badgeLayer.backgroundColor = (dark ? NSColor(calibratedWhite:0.17,alpha:0.98) :
            NSColor(srgbRed:0.94,green:0.97,blue:0.96,alpha:0.98)).cgColor
        return NSImage(size:size,flipped:false) { _ in
            icon?.draw(in:CGRect(x:6,y:5,width:18,height:18))
            title.draw(in:CGRect(x:30,y:6,width:titleWidth,height:16))
            preview.draw(in:CGRect(x:35+titleWidth,y:6,width:textWidth,height:16))
            return true
        }
    }

    private func placement(_ size:CGSize, near rect:CGRect, below:Bool, avoiding card:CGRect?) -> CGRect {
        let safe = (window.flatMap { panel in panel.screen.map { panel.convertFromScreen($0.visibleFrame) } }
            ?? bounds).intersection(bounds).insetBy(dx:6,dy:6)
        let x = max(safe.minX,min(rect.minX,safe.maxX-size.width))
        func position(_ x:CGFloat, _ y:CGFloat) -> CGRect {
            CGRect(origin:CGPoint(x:round(x),y:round(max(safe.minY,min(y,safe.maxY-size.height)))),size:size)
        }
        let top = rect.maxY+6, bottom = rect.minY-size.height-6
        let middle = rect.midY-size.height/2
        let alternative = below ? top : bottom
        var candidates = [position(x,below ? bottom : top),position(rect.maxX+6,middle),
                          position(rect.minX-size.width-6,middle),position(x,alternative)]
        if let card {
            // For a full-width row on the edge, use the space beside the input bar.
            candidates += [position(card.maxX+6,alternative),position(card.minX-size.width-6,alternative),
                           position(x,below ? card.maxY+6 : card.minY-size.height-6)]
        }
        return candidates.first { candidate in
            safe.contains(candidate) && !candidate.intersects(rect.insetBy(dx:-2,dy:-2))
                && card?.intersects(candidate) != true
        } ?? candidates[0]
    }

    private func move(_ part:CALayer, to frame:CGRect?, animated:Bool) {
        let previous = part.presentation() ?? part
        let start = previous.frame
        let alpha = previous.opacity
        part.removeAllAnimations()
        part.opacity = frame == nil ? 0 : 1
        if let frame { part.frame = frame }
        guard animated else { return }
        func ease(_ key:String, from:Any, to:Any) {
            let animation = CABasicAnimation(keyPath:key)
            animation.fromValue = from
            animation.toValue = to
            animation.duration = frame == nil ? 0.065 : 0.095
            animation.timingFunction = CAMediaTimingFunction(name:.easeOut)
            part.add(animation,forKey:key)
        }
        // A large jump must not sweep over unrelated windows.
        let nearby = frame.map {
            start.insetBy(dx:-48,dy:-48).intersects($0) &&
                abs(start.minX-$0.minX) <= 240 && abs(start.minY-$0.minY) <= 120
        } ?? true
        if alpha != part.opacity || !nearby { ease("opacity",from:nearby ? alpha : 0,to:part.opacity) }
        if let frame, nearby, alpha > 0, start != frame {
            ease("position",from:start.origin,to:frame.origin)
            if part === outline { ease("bounds",from:CGRect(origin:.zero,size:start.size),to:part.bounds) }
        }
    }

    func show(_ rect:CGRect, selection:Selection, animated:Bool, labelBelow:Bool = false,
              selected:Bool = true, avoiding card:CGRect? = nil, showLabel:Bool = true, pinned:Bool = false) {
        guard !rect.isEmpty, selection.hasContent else { hide(animated:false); return }
        let animate = animated && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        let dark = effectiveAppearance.bestMatch(from:[.darkAqua,.aqua]) == .darkAqua
        let accent = dark ? NSColor(srgbRed:0.49,green:0.83,blue:0.69,alpha:1) : jade
        let large = selection.isCard || (selection.png != nil && rect.height >= 64 && rect.width >= 64)
        outline.cornerRadius = large ? 12 : 4
        outline.borderWidth = large && selected ? 2 : 1
        outline.borderColor = accent.withAlphaComponent(selected ? 1 : 0.74).cgColor
        outline.backgroundColor = accent.withAlphaComponent(large ? 0.09 : selected ? 0.17 : 0.11).cgColor
        move(outline,to:rect.integral.insetBy(dx:-1,dy:-1),animated:animate)
        if pinned {
            let side:CGFloat = large ? 22 : 16
            let x = large ? rect.minX+7 : rect.minX >= side+2 ? rect.minX-side-2 : rect.maxX+2
            let y = large ? rect.maxY-side-7 : rect.midY-side/2
            let box = CGRect(x:max(0,min(x,bounds.width-side)),y:max(0,min(y,bounds.height-side)),width:side,height:side)
            move(check,to:box.integral,animated:animate && check.opacity == 0)
        } else { move(check,to:nil,animated:false) }
        guard showLabel && !large else { move(badgeLayer,to:nil,animated:animate); return }
        let image = badge(selection,dark:dark)
        badgeLayer.contentsScale = window?.backingScaleFactor ?? 2
        badgeLayer.contents = image.layerContents(forContentsScale:badgeLayer.contentsScale)
        move(badgeLayer,to:placement(image.size,near:rect,below:labelBelow,avoiding:card),animated:animate)
    }

    func hide(animated:Bool = true) {
        let animate = animated && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        move(outline,to:nil,animated:animate)
        move(badgeLayer,to:nil,animated:animate)
        move(check,to:nil,animated:animate)
        CATransaction.commit()
    }
}

// A replacement supersedes unresolved clicks. Additions (including removals)
// commit in pointer order, even when different screens finish out of order.
final class PointPickOrder {
    private var issued = 0
    private var settled = 0
    private var results: [Int:() -> Void] = [:]
    private var pressed = false
    var pendingChanged: ((Bool) -> Void)?
    var pending: Bool { pressed || issued != settled }

    // An earlier replacement may remove the item currently under the pointer.
    // In that case resolve the target first and decide whether to toggle in order.
    func canSkipLookup(at point:CGPoint, pinned:[CGRect]) -> Bool {
        issued == settled && pinned.contains(where:{ $0.contains(point) })
    }
    func press() { pressed = true; pendingChanged?(true) }
    func release(adding:Bool) -> Int {
        if !adding { results.removeAll(); settled = issued }
        issued += 1
        pressed = false
        return issued
    }
    func resolve(_ ticket:Int, _ apply:@escaping () -> Void) {
        guard ticket > settled, ticket <= issued, results[ticket] == nil else { return }
        results[ticket] = apply
        while let next = results.removeValue(forKey:settled + 1) {
            settled += 1
            next()
        }
        pendingChanged?(pending)
    }
    func cancel() {
        results.removeAll()
        settled = issued
        pressed = false
        pendingChanged?(false)
    }
}

final class Picker: NSView {
    var order = PointPickOrder()
    var choose: ((Selection, CGRect, Bool, CGPoint) -> Void)?
    var unpick: ((CGPoint) -> Bool)?
    var composer: (() -> CGRect?)?
    var allowsPick: (() -> Bool)?
    private var pinned: [UUID:PointMark] = [:]
    private var selectedAreas: [CGRect] = []
    private var hoverVersion = 0
    private var inside = false
    var cancel: (() -> Void)?
    private var origin: CGPoint?
    private var drag: CGRect?
    private var target: Target?
    private var last: CGPoint?
    private var timer: Timer?
    private var probing = false
    private var choosing: Bool { order.pending && origin == nil }
    private var pointer: CGPoint?
    let trusted = AXIsProcessTrusted()
    private var missed = false
    private var prepared = Set<pid_t>()
    private var icons = [pid_t:NSImage]()
    private lazy var mark = PointMark(frame:bounds)
    private var local: CanvasKind?
    private let resolver = DispatchQueue(label:"com.kteam.point.selection",qos:.userInteractive)
    override var acceptsFirstResponder: Bool { true }
    override var mouseDownCanMoveWindow: Bool { false }
    override var needsPanelToBecomeKey: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    private var activeCursor: NSCursor = PointCursor.pick
    override func resetCursorRects() { addCursorRect(bounds,cursor:activeCursor) }
    private func isOverCard(_ point:CGPoint) -> Bool {
        guard bounds.contains(point), let window else { return true }
        return composer?()?.contains(window.convertPoint(toScreen:point)) == true
    }
    private func updateCursor() {
        guard inside || origin != nil else { return }
        let next: NSCursor
        if target?.secure == true { next = .operationNotAllowed }
        else if drag != nil { next = PointCursor.crop }
        else if origin != nil || choosing { next = PointCursor.pressed }
        else if NSEvent.modifierFlags.contains(.command) {
            next = selectedAreas.contains(where: { $0.contains(pointer ?? .zero) }) ? PointCursor.remove : PointCursor.add
        } else { next = selectedAreas.isEmpty && target == nil ? PointCursor.pick : PointCursor.pressed }
        guard next !== activeCursor, let window, window.isVisible else { return }
        activeCursor = next
        window.invalidateCursorRects(for:self)
        next.set()
    }
    func start() {
        addSubview(mark)
        timer = Timer.scheduledTimer(withTimeInterval: 1/30, repeats: true) { [weak self] _ in self?.probe() }
        probe()
    }
    func stop() {
        timer?.invalidate()
        timer = nil
        hoverVersion += 1
    }
    func pin(_ values:[(UUID,CGRect,Selection)], below:Bool, avoiding card:CGRect?) {
        guard let window else { return }
        var previous = pinned
        pinned.removeAll()
        selectedAreas = []
        for (id,area,selection) in values where window.frame.intersects(area) {
            let rect = window.convertFromScreen(area)
            let pin = previous.removeValue(forKey:id) ?? PointMark(frame:bounds)
            if pin.superview == nil { addSubview(pin,positioned:.below,relativeTo:mark) }
            pinned[id] = pin
            selectedAreas.append(rect)
            pin.show(rect, selection:selection, animated:true, labelBelow:below,
                     avoiding:card.map { window.convertFromScreen($0) }, showLabel:values.count == 1, pinned:true)
        }
        for pin in previous.values { pin.removeFromSuperview() }
        updateMark()
        updateCursor()
    }
    private func locate(_ p: CGPoint, clicked:Bool = false, then: @escaping (PointLookup) -> Void) {
        guard trusted, let window else { then(.empty); return }
        let point = flipped(CGRect(origin:window.convertPoint(toScreen:p),size:.zero)).origin
        let screen = flipped(window.frame)
        guard let source = PointWindow.at(point) else { then(.empty); return }
        let maxArea = bounds.width * bounds.height * 0.55
        let prepare = prepared.insert(source.pid).inserted
        let url = prepare ? NSRunningApplication(processIdentifier:source.pid)?.bundleURL : nil
        resolver.async { [weak self] in
            // Chromium/Electron may not expose the web accessibility tree until requested.
            let chromium = url.map { root in
                ["Electron Framework","Google Chrome Framework","Chromium Framework","Microsoft Edge Framework"].contains {
                    FileManager.default.fileExists(atPath:root.appendingPathComponent("Contents/Frameworks/"+$0+".framework").path)
                }
            } ?? false
            if chromium {
                let application = AXUIElementCreateApplication(source.pid)
                AXUIElementSetMessagingTimeout(application,0.12)
                AXUIElementSetAttributeValue(application,"AXManualAccessibility" as CFString,kCFBooleanTrue)
            }
            let result = autoreleasepool { () -> PointLookup in
                let found = lookup(point,source:source,screen:screen,clicked:clicked)
                if chromium, case .empty = found {
                    Thread.sleep(forTimeInterval:0.07)
                    return lookup(point,source:source,screen:screen,clicked:clicked)
                }
                return found
            }
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                guard let current = PointWindow.at(point), current.id == source.id, current.pid == source.pid,
                      current.frame == source.frame else { then(.empty); return }
                guard case .target(var found) = result else { then(result); return }
                found.windowID = source.id
                if found.secure { then(.target(found)); return }
                guard found.frame.width*found.frame.height < maxArea else { then(.empty); return }
                if self.icons[source.pid] == nil { self.icons[source.pid] = NSRunningApplication(processIdentifier:source.pid)?.icon }
                found.appIcon = self.icons[source.pid]
                then(.target(found))
            }
        }
    }
    private func probe() {
        guard !choosing, origin == nil, let window, window.isVisible else { return }
        let p = window.mouseLocationOutsideOfEventStream
        if isOverCard(p) || allowsPick?() == false {
            if inside {
                inside = false
                hoverVersion += 1
                last = nil
                target = nil
                local = nil
                missed = false
                mark.hide()
                needsDisplay = true
                if bounds.contains(p) { NSCursor.arrow.set() }
            }
            return
        }
        if !inside {
            inside = true
            activeCursor = PointCursor.pick
            activeCursor.set()
        }
        updateCursor()
        if pointer != p {
            pointer = p
            if missed || local != nil || !trusted || target?.secure == true { needsDisplay = true }
            missed = false
            if target != nil, targetRect?.contains(p) != true {
                target = nil
                mark.hide()
                updateCursor()
            }
        }
        guard trusted, !probing, p != last else { return }
        last = p
        probing = true
        let version = hoverVersion
        locate(p) { [weak self] found in
            guard let self else { return }
            self.probing = false
            guard self.hoverVersion == version, !self.choosing, self.origin == nil,
                  let window = self.window, window.isVisible, !self.isOverCard(window.mouseLocationOutsideOfEventStream) else { return }
            // A slow AX reply can arrive while the mouse is still moving.
            // Reuse it only inside the same object. Clicks always hit-test anew.
            let latest = window.mouseLocationOutsideOfEventStream
            if latest != p {
                let point = flipped(CGRect(origin:window.convertPoint(toScreen:latest),size:.zero)).origin
                guard case .target(let item) = found, item.frame.contains(point),
                      let current = PointWindow.at(point), current.id == item.windowID else { return }
            }
            let old = self.target
            let oldLocal = self.local
            self.target = nil
            self.local = nil
            switch found {
            case .target(let item):
                self.target = item
                if let old, old.frame == item.frame, old.windowID == item.windowID,
                   old.quote == item.quote, old.secure == item.secure { return }
            case .local(let kind): self.local = kind
            default: break
            }
            if oldLocal != self.local || old?.secure == true || self.target?.secure == true { self.needsDisplay = true }
            if old != nil || self.target != nil { self.updateMark() }
            self.updateCursor()
        }
    }
    private var targetRect: CGRect? {
        guard let target, let window else { return nil }
        return window.convertFromScreen(flipped(target.frame)).intersection(bounds)
    }
    private func updateMark() {
        if drag == nil, let target, !target.secure, let rect = targetRect,
           !selectedAreas.contains(where:{ $0.equalTo(rect) }) {
            let avoid = composer?().flatMap { window?.convertFromScreen($0) }
            mark.show(rect,selection:target.selection,animated:true,selected:origin != nil || choosing,avoiding:avoid)
        } else { mark.hide(animated:drag == nil && target?.secure != true) }
    }
    override func draw(_ dirtyRect: NSRect) {
        NSColor.black.withAlphaComponent(drag == nil ? 0.008 : 0.055).setFill()
        bounds.fill()
        if let rect = drag, target?.secure != true {
            let box = NSBezierPath(roundedRect:rect.insetBy(dx:-1,dy:-1),xRadius:4,yRadius:4)
            jade.setStroke()
            jade.withAlphaComponent(0.09).setFill()
            box.fill()
            box.lineWidth = 1.5
            box.stroke()
            for x in [rect.minX,rect.maxX] { for y in [rect.minY,rect.maxY] {
                NSColor.white.setFill()
                let dot = NSBezierPath(ovalIn:NSRect(x:x-3,y:y-3,width:6,height:6))
                dot.fill(); dot.stroke()
            }}
        }
        guard inside || drag != nil else { return }
        let hint: String
        if target?.secure == true { hint = "密码输入框不可选取" }
        else if let drag { hint = "\(Int(drag.width)) × \(Int(drag.height))    松开截图" }
        else if !trusted { hint = "按 A 开启辅助功能，或拖动截图" }
        else if missed { hint = local == nil ? "请点选文字，或拖动截图" : "没有识别到文字，可拖动截图" }
        else if let local { hint = choosing ? "正在本机识别文字…" : local.hint + " · 仅在本机处理" }
        else { return }
        let label = NSAttributedString(string:hint,attributes:[.font:NSFont.systemFont(ofSize:12,weight:.medium),
            .foregroundColor:NSColor.labelColor])
        let size = label.size()
        let p = window?.mouseLocationOutsideOfEventStream ?? .zero
        let width = ceil(size.width)+22
        let x = max(8,min(p.x-8,bounds.maxX-width-8))
        let y = p.y+76 <= bounds.maxY ? p.y+14 : p.y-72
        let pill = NSRect(x:x,y:y,width:width,height:28)
        let shape = NSBezierPath(roundedRect:pill,xRadius:10,yRadius:10)
        NSColor.windowBackgroundColor.setFill()
        shape.fill()
        NSColor.separatorColor.setStroke()
        shape.stroke()
        label.draw(at:NSPoint(x:pill.minX+11,y:round(pill.midY-size.height/2)))
    }
    override func mouseDown(with event:NSEvent) {
        guard allowsPick?() != false else { return }
        order.press()
        hoverVersion += 1
        last = nil
        inside = true
        origin = event.locationInWindow
        pointer = origin
        if target?.secure != true, targetRect?.contains(event.locationInWindow) != true { target = nil }
        updateMark()
        updateCursor()
    }
    override func mouseDragged(with event:NSEvent) {
        guard let origin else { return }
        let p = event.locationInWindow
        let rect = CGRect(x:min(origin.x,p.x), y:min(origin.y,p.y),width:abs(p.x-origin.x),height:abs(p.y-origin.y)).intersection(bounds)
        let dragging = drag != nil
        if max(rect.width,rect.height) >= 5 { drag = rect } else { drag = nil }
        if dragging != (drag != nil) { updateMark() }
        updateCursor()
        needsDisplay = true
    }
    override func mouseUp(with event:NSEvent) {
        guard let start = origin, let window else { return }
        let adding = event.modifierFlags.contains(.command)
        let removing = adding && drag == nil && order.canSkipLookup(at:start,pinned:selectedAreas)
        let ticket = order.release(adding:adding)
        let box = drag
        origin = nil
        drag = nil
        needsDisplay = true
        let point = window.convertPoint(toScreen:start)
        let area = CGRect(origin:point,size:.zero)
        func complete(_ result:PointLookup, selection:Selection? = nil, rect:CGRect? = nil) {
            order.resolve(ticket) { [weak self] in
                guard let self, let window = self.window, window.isVisible, self.allowsPick?() != false else { return }
                defer { self.updateMark(); self.updateCursor(); self.needsDisplay = true }
                self.target = nil
                self.missed = false
                if adding && box == nil && self.unpick?(point) == true { return }
                if let selection {
                    self.choose?(selection,rect ?? area,adding,point)
                    return
                }
                switch result {
                case .target(let found):
                    if found.secure { self.target = found; return }
                    let rect = flipped(found.frame).intersection(window.frame)
                    if !found.quote.isEmpty, !rect.isEmpty {
                        self.choose?(found.selection,rect,adding,point)
                        return
                    }
                case .needsScreen:
                    self.choose?(Selection(warning:"本机文字识别需要屏幕录制权限。识别的画面不会保存或上传。"),area,adding,point)
                    return
                default: break
                }
                self.missed = true
            }
        }
        if let box {
            guard box.width >= 5, box.height >= 5, target?.secure != true else { complete(.empty); return }
            let bounds = window.convertToScreen(box)
            complete(.empty,selection:captureDrag(bounds,below:window),rect:bounds)
        } else if removing {
            complete(.empty)
        } else if !trusted {
            complete(.empty,selection:Selection(needsAccessibility:true))
        } else {
            // Recheck the exact click. Hover never supplies the quoted text.
            updateCursor()
            locate(start,clicked:true) { complete($0) }
        }
    }
    private func captureDrag(_ area: CGRect, below window:NSWindow) -> Selection {
        guard CGPreflightScreenCaptureAccess() else {
            return Selection(warning:"框选需要屏幕录制权限，授权后重新唤起随处问。")
        }
        // The composer is above this window. All marks are its subviews.
        guard let image = CGWindowListCreateImage(flipped(area),.optionOnScreenBelowWindow,CGWindowID(window.windowNumber),[.bestResolution]),
              let data = NSBitmapImageRep(cgImage:image).representation(using:.png,properties:[:]), data.count <= 4*1024*1024 else {
            return Selection(warning:"无法截取此区域，请缩小范围后重选。")
        }
        return Selection(png:data)
    }
    override func rightMouseDown(with event:NSEvent) { cancel?() }
    override func keyDown(with event:NSEvent) {
        if event.keyCode == 53 { cancel?(); return }
        if event.keyCode == 49 && !order.pending { choose?(Selection(),CGRect(origin:NSEvent.mouseLocation,size:.zero),false,NSEvent.mouseLocation) }
        if event.keyCode == 0 && !trusted {
            requestTextSelection()
        }
    }
    deinit { timer?.invalidate() }
}


func requestTextSelection() {
    AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String:true] as CFDictionary)
    NSWorkspace.shared.open(URL(string:"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!)
    NSApp.terminate(nil)
}
