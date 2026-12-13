import AppKit

struct PointNode {
    let element: AXUIElement
    let role: String
    let frame: CGRect
    var classes: [String] { attribute(element,"AXDOMClassList") as? [String] ?? [] }
    var subrole: String { attribute(element,kAXSubroleAttribute) as? String ?? "" }
}

func boundedChildren(_ item: AXUIElement, limit: Int) -> [AXUIElement]? {
    var count = 0
    guard AXUIElementGetAttributeValueCount(item,kAXChildrenAttribute as CFString,&count) == .success,
          count <= limit else { return nil }
    if count == 0 { return [] }
    var result: CFArray?
    guard AXUIElementCopyAttributeValues(item,kAXChildrenAttribute as CFString,0,count,&result) == .success,
          let children = result as? [AXUIElement], children.count == count else { return nil }
    return children
}

struct MessageText {
    var parts: [(CGRect,String)] = []

    mutating func append(_ raw: String, at frame: CGRect) {
        // Icon fonts and object replacement characters are not message text.
        let value = String(raw.unicodeScalars.filter { $0.properties.generalCategory != .privateUse && $0.value != 0xFFFC })
        guard !value.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty else { return }
        if let last = parts.last, last.0 == frame && last.1 == value { return }
        parts.append((frame,value))
    }

    var quote: String {
        var result = ""
        var previous: CGRect?
        for (box,text) in parts {
            if let last = previous, !result.hasSuffix("\n"), !text.hasPrefix("\n") {
                if box.minY >= last.maxY - 2 || box.maxY <= last.minY + 2 {
                    result += "\n"
                } else if box.minX - last.maxX >= 3 && result.last?.isWhitespace == false && text.first?.isWhitespace == false {
                    result += " "
                }
            }
            result += text
            previous = box
        }
        return result.trimmingCharacters(in:.whitespacesAndNewlines)
    }
}

// A chat message needs an explicit container. A row, arbitrary web group
// or an editor may contain unrelated text.
private func isBubble(_ node:PointNode, bundle:String) -> Bool {
    guard node.role == "AXGroup" else { return false }
    let classes = node.classes
    if bundle == "com.yzj.cloudhub.mac", classes.contains("msg-box"), classes.contains("text-msg") { return true }
    return classes.contains("message-bubble") || classes.contains("chat-bubble")
}

private func messageRoot(_ path: [PointNode], bundle: String) -> PointNode? {
    for (index,child) in path.enumerated() {
        guard ["AXGroup","AXListItem","AXRow"].contains(child.role) else { continue }
        if isBubble(child,bundle:bundle) { return child }
        if index+1 < path.count, path[index+1].subrole == "AXApplicationLog" { return child }
    }
    return nil
}

// An embedded webview can steal a hit from the active chat. Only follow
// the focused composer to its own chat pane, never search other tabs.
func focusedChat(_ app:AXUIElement, point:CGPoint, viewport:CGRect) -> AXUIElement? {
    var current = attribute(app,kAXFocusedUIElementAttribute)
    for _ in 0..<12 {
        guard let value = current, CFGetTypeID(value) == AXUIElementGetTypeID() else { break }
        let node = value as! AXUIElement
        guard !protectedField(node) else { return nil }
        if (attribute(node,"AXDOMClassList") as? [String])?.contains("main-content-area") == true,
           let frame = boundsOf(node), frame.contains(point), viewport.contains(frame) { return node }
        if attribute(node,kAXRoleAttribute) as? String == "AXWebArea" { break }
        current = attribute(node,kAXParentAttribute)
    }
    return nil
}

func messageTarget(_ path: [PointNode], bundle: String, app: String, point: CGPoint,
                   viewport: CGRect, deadline: TimeInterval) -> Target? {
    guard let node = messageRoot(path,bundle:bundle), node.frame.contains(point), viewport.insetBy(dx:-2,dy:-2).contains(node.frame) else { return nil }
    var remaining = 144
    var text = MessageText()
    func collect(_ element:AXUIElement, depth:Int) -> Bool {
        guard remaining > 0, depth < 15, ProcessInfo.processInfo.systemUptime < deadline else { return false }
        remaining -= 1
        let role = attribute(element,kAXRoleAttribute) as? String ?? ""
        guard !protectedField(element) else { return false }
        if attribute(element,"AXHidden") as? Bool == true { return true }
        guard let frame = boundsOf(element), node.frame.insetBy(dx:-3,dy:-3).contains(frame) else { return true }
        switch role {
        case "AXStaticText":
            if let value = labelOf(element,role:role) { text.append(value,at:frame) }
        case "AXImage" where frame.width <= 36 && frame.height <= 36:
            if let label = attribute(element,kAXDescriptionAttribute) as? String, label.count <= 16 {
                text.append(label,at:frame)
            }
        case "AXGroup","AXLink","AXHeading","AXList","AXListItem","AXRow","AXCell","AXTable","AXOutline":
            guard let children = boundedChildren(element,limit:remaining) else { return false }
            if children.isEmpty, role == "AXLink", let value = labelOf(element,role:role) {
                text.append(value,at:frame)
            }
            for child in children where !collect(child,depth:depth+1) { return false }
        case "AXTextArea","AXTextField","AXComboBox","AXWebArea","AXScrollArea": return false
        default: break
        }
        return true
    }
    guard collect(node.element,depth:0) else { return nil }
    let quote = text.quote
    guard !quote.isEmpty, quote.utf16.count <= 12000 else { return nil }
    // Log rows can extend through a column of action buttons outside the
    // bubble. Preserve the content padding while excluding that column.
    var frame = node.frame
    if !isBubble(node,bundle:bundle) {
        let content = text.parts.reduce(CGRect.null) { $0.union($1.0) }
        frame = content.insetBy(dx:-16,dy:-12).intersection(frame)
        guard frame.contains(point) else { return nil }
    }
    return Target(frame:frame,app:app,quote:quote,secure:false,source:.message)
}

// Listing selection inspects structure before reading any static text.
// A photo's description, link label or group value may include hidden content.
protocol ListingNode {
    var role:String { get }
    var subrole:String { get }
    var frame:CGRect { get }
    var listingBlocked:Bool { get }
    var listingText:String? { get }
    func listingChildren(limit:Int, deadline:TimeInterval) -> [Self]?
}

extension PointNode: ListingNode {
    var listingBlocked:Bool {
        protectedField(element) || attribute(element,"AXHidden") as? Bool == true ||
            attribute(element,"AXVisible") as? Bool == false || attribute(element,"AXEditable") as? Bool == true ||
            (role == "AXGroup" && classes.contains { $0 == "message-bubble" || $0 == "chat-bubble" })
    }
    var listingText:String? {
        guard attribute(element,kAXRoleAttribute) as? String == "AXStaticText",
              boundsOf(element) == frame, !listingBlocked else { return nil }
        return attribute(element,kAXValueAttribute) as? String
    }
    func listingChildren(limit:Int, deadline:TimeInterval) -> [PointNode]? {
        guard let children = boundedChildren(element,limit:limit) else { return nil }
        var nodes = [PointNode]()
        for child in children {
            guard ProcessInfo.processInfo.systemUptime < deadline,
                  let role = attribute(child,kAXRoleAttribute) as? String, let frame = boundsOf(child) else { return nil }
            nodes.append(PointNode(element:child,role:role,frame:frame))
        }
        return nodes
    }
}

private let listingPrice = try! NSRegularExpression(pattern:#"\p{Sc}\s*\d[\d.,]*(?:\s*元)?|\d\s*元"#)

// Only a large photo or a whole-card link can expand the hit. Never climb
// through the first list item to a parent containing neighbouring offers.
func listingTarget<Node:ListingNode>(_ path:[Node], bundle:String, app:String, point:CGPoint,
                                     viewport:CGRect, deadline:TimeInterval) -> Target? {
    guard let hit = path.first, hit.frame.contains(point), hit.role == "AXImage" || hit.role == "AXLink",
          ProcessInfo.processInfo.systemUptime < deadline,
          !["com.yzj.cloudhub.mac","com.tencent.xinwechat","com.kingsoft.wpsoffice.mac","com.microsoft.excel",
            "com.microsoft.powerpoint"].contains(bundle.lowercased()) else { return nil }
    func item(_ node:Node) -> Bool {
        node.role == "AXListItem" || (node.role == "AXGroup" && node.subrole == "AXListItem")
    }
    var root:Node?
    for node in path.prefix(while:{ $0.role != "AXWebArea" }) {
        guard ProcessInfo.processInfo.systemUptime < deadline,
              ["AXImage","AXGroup","AXList","AXListItem","AXLink","AXHeading"].contains(node.role),
              node.subrole != "AXApplicationLog", !node.listingBlocked else { return nil }
        guard root == nil else { continue }
        if item(node) { root = node }
        else if node.role == "AXLink" {
            if hit.role == "AXLink" || node.frame.height > hit.frame.height+20 || node.frame.width > hit.frame.width+32 {
                root = node
            }
        } else if !["AXImage","AXGroup"].contains(node.role) { return nil }
    }
    guard let root, root.frame.contains(point), viewport.contains(root.frame),
          (128...760).contains(root.frame.width), (100...640).contains(root.frame.height),
          root.frame.width * root.frame.height < viewport.width * viewport.height * 0.55 else { return nil }
    var remaining = 48
    var photo:CGRect?
    var links = 0
    var labels = [Node]()
    func visit(_ node:Node, depth:Int) -> Bool {
        guard remaining > 0, depth < 9, ProcessInfo.processInfo.systemUptime < deadline,
              root.frame.insetBy(dx:-2,dy:-2).contains(node.frame), !node.listingBlocked,
              node.subrole != "AXApplicationLog", depth == 0 || !item(node) else { return false }
        remaining -= 1
        switch node.role {
        case "AXImage":
            if node.frame.width <= 32 && node.frame.height <= 32 { return !node.frame.contains(point) }
            guard photo == nil, node.frame.width >= 84, node.frame.height >= 64,
                  node.frame.width * node.frame.height >= root.frame.width * root.frame.height * 0.16,
                  hit.role == "AXLink" || node.frame == hit.frame else { return false }
            photo = node.frame
        case "AXStaticText":
            guard !node.frame.contains(point), labels.count < 16 else { return false }
            labels.append(node)
        case "AXLink","AXGroup","AXHeading","AXListItem":
            if node.role == "AXLink" { links += 1 }
            guard links <= 1, let children = node.listingChildren(limit:remaining,deadline:deadline) else { return false }
            for child in children where !visit(child,depth:depth+1) { return false }
        default: return false
        }
        return true
    }
    guard visit(root,depth:0), let photo, labels.count >= 2 else { return nil }
    var text = MessageText()
    var title = false
    for label in labels {
        guard ProcessInfo.processInfo.systemUptime < deadline,
              let value = label.listingText, value.utf16.count <= 180 else { return nil }
        text.append(value,at:label.frame)
        if !photo.contains(label.frame), value.range(of:#"\p{L}{2,}"#,options:.regularExpression) != nil,
           listingPrice.firstMatch(in:value,range:NSRange(location:0,length:value.utf16.count)) == nil { title = true }
    }
    let quote = text.quote
    guard title, quote.utf16.count <= 800, ProcessInfo.processInfo.systemUptime < deadline,
          listingPrice.numberOfMatches(in:quote,range:NSRange(location:0,length:quote.utf16.count)) == 1 else { return nil }
    return Target(frame:root.frame,app:app,quote:quote,secure:false,isCard:true)
}

// A transparent host view can win the point hit even when its sibling exposes
// a complete web tree. Search only the branch under this point in this window.
func webTarget(in root:AXUIElement, point:CGPoint, app:String, bundle:String,
               viewport:CGRect, deadline:TimeInterval, chatOnly:Bool = false, insideWeb:Bool = false) -> Target? {
    var remaining = 360
    func visit(_ element:AXUIElement, ancestors:[PointNode], web:Bool) -> Target? {
        guard remaining > 0, ancestors.count < 32, ProcessInfo.processInfo.systemUptime < deadline else { return nil }
        remaining -= 1
        guard let frame = boundsOf(element), frame.contains(point),
              let role = attribute(element,kAXRoleAttribute) as? String else { return nil }
        if protectedField(element) { return Target(frame:frame,app:app,quote:"",secure:true) }
        guard attribute(element,"AXHidden") as? Bool != true else { return nil }
        let here = PointNode(element:element,role:role,frame:frame)
        let path = [here] + ancestors
        let inside = web || role == "AXWebArea"
        if inside, ancestors.first?.subrole == "AXApplicationLog" || isBubble(here,bundle:bundle),
           let target = messageTarget(path,bundle:bundle,app:app,point:point,viewport:viewport,deadline:deadline) {
            return target
        }
        if inside && !chatOnly, let card = listingTarget(path,bundle:bundle,app:app,point:point,viewport:viewport,deadline:deadline) {
            return card
        }
        if inside && !chatOnly && ["AXStaticText","AXButton","AXLink","AXCell","AXHeading"].contains(role),
           let label = labelOf(element,role:role) {
            return Target(frame:frame,app:app,quote:label,secure:false)
        }
        guard ["AXWindow","AXGroup","AXSplitGroup","AXScrollArea","AXWebArea","AXList","AXListItem",
               "AXRow","AXTable","AXCell","AXLink","AXHeading"].contains(role),
              let children = boundedChildren(element,limit:512) else { return nil }
        for child in children.reversed() {
            if remaining <= 0 || ProcessInfo.processInfo.systemUptime >= deadline { break }
            if let found = visit(child,ancestors:path,web:inside) { return found }
        }
        return nil
    }
    return visit(root,ancestors:[],web:chatOnly || insideWeb)
}
