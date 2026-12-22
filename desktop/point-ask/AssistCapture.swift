import AppKit
import Carbon.HIToolbox
import CryptoKit
import Security
import Vision

// KTeamPoint also serves one-shot, non-interactive screen requests. No app
// delegate, clipboard, picker panel or general-purpose command is involved.
enum AssistCapture {
    private static let flags = SecCSFlags(rawValue:0)

    static func identity(_ pid:pid_t, _ bundle:String) -> String? {
        var state = proc_bsdinfo()
        let size = Int32(MemoryLayout.size(ofValue:state))
        var guest:SecCode?, code:SecStaticCode?, info:CFDictionary?
        guard proc_pidinfo(pid,PROC_PIDTBSDINFO,0,&state,size) == size,
              SecCodeCopyGuestWithAttributes(nil,[kSecGuestAttributePid:pid] as CFDictionary,flags,&guest) == errSecSuccess,
              let guest, SecCodeCheckValidity(guest,flags,nil) == errSecSuccess,
              SecCodeCopyStaticCode(guest,flags,&code) == errSecSuccess, let code,
              SecCodeCopySigningInformation(code,flags,&info) == errSecSuccess,
              let info, let hash = (info as NSDictionary)[kSecCodeInfoUnique] as? Data,
              (info as NSDictionary)[kSecCodeInfoIdentifier] as? String == bundle else { return nil }
        return "\(state.pbi_start_tvsec).\(state.pbi_start_tvusec)-\(hash.base64EncodedString())"
    }

    // A capture can add a sharing indicator after the original binding.
    // Only a proven indicator may coexist with the single document.
    static func documentWindow<T>(_ windows:[T],standard:(T)->Bool,indicator:(T)->Bool) -> T? {
        guard (1...2).contains(windows.count), let index = windows.firstIndex(where:standard) else { return nil }
        if windows.count == 2 {
            let other = windows[1-index]
            guard !standard(other), indicator(other) else { return nil }
        }
        return windows[index]
    }

    private static func document(_ app:NSRunningApplication, _ bundle:String, _ area:CGRect) -> String? {
        guard ["com.apple.TextEdit","com.apple.Preview"].contains(bundle),
              app.bundleURL?.path.hasPrefix("/System/Applications/") == true,
              AXIsProcessTrusted() else { return nil }
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root,0.25)
        func attribute(_ element:AXUIElement, _ name:String) -> CFTypeRef? {
            var object:CFTypeRef?
            guard AXUIElementCopyAttributeValue(element,name as CFString,&object) == .success else { return nil }
            return object
        }
        let deadline = ProcessInfo.processInfo.systemUptime + 0.25
        guard let windows = attribute(root,kAXWindowsAttribute) as? [AXUIElement],
              let window = documentWindow(windows,standard:{ node in
                  attribute(node,kAXSubroleAttribute) as? String == kAXStandardWindowSubrole
              },indicator:{ node in
                  proveIndicator(node,pid:app.processIdentifier,area:area,target:.null,until:deadline)
              }),
              let geometry = fields(window,[kAXPositionAttribute,kAXSizeAttribute],deadline), bounds(geometry) == area,
              let file = attribute(window,kAXDocumentAttribute) as? String, let url = URL(string:file),
              url.isFileURL, url.host?.isEmpty != false,
              let resource = try? url.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey,.volumeIsLocalKey,.isUbiquitousItemKey]),
              resource.isRegularFile == true, resource.isSymbolicLink == false, resource.volumeIsLocal == true,
              resource.isUbiquitousItem != true else { return nil }
        var pending = [window], remaining = 1000
        while let node = pending.popLast() {
            remaining -= 1
            guard remaining >= 0, let role = attribute(node,kAXRoleAttribute) as? String,
                  !["AXTabGroup","AXSheet","AXDrawer","AXDialog","AXPopover"].contains(role),
                  attribute(node,kAXSubroleAttribute) as? String != "AXSecureTextField" else { return nil }
            var children:CFTypeRef?
            let status = AXUIElementCopyAttributeValue(node,kAXChildrenAttribute as CFString,&children)
            if status == .attributeUnsupported || status == .noValue { continue }
            guard status == .success, let list = children as? [AXUIElement], list.count <= remaining else { return nil }
            pending.append(contentsOf:list)
        }
        var state = stat()
        guard attribute(window,kAXDocumentAttribute) as? String == file, lstat(url.path,&state) == 0 else { return nil }
        let value = "\(file)\n\(state.st_dev)-\(state.st_ino)-\(state.st_mtimespec.tv_sec)-\(state.st_mtimespec.tv_nsec)"
        return Data(SHA256.hash(data:Data(value.utf8))).base64EncodedString()
    }

    static func allowedApp(_ bundle:String, _ name:String) -> Bool {
        let identifier = bundle.lowercased()
        return !identifier.hasPrefix("com.kteam.") &&
            !["password","securityagent","authenticator","loginwindow","keychain","wallet","systempreferences","systemsettings","notificationcenter","passkey","bitwarden","keepass","lastpass","dashlane","com.trycua.driver"].contains(where:identifier.contains) &&
            !["kteam","密码","钥匙串","系统设置"].contains(where:name.lowercased().contains)
    }

    // The signed driver's cursor lives on a transparent display-sized layer.
    // Match its geometry in the same Quartz coordinates as the window list.
    static func cursorSurface(_ pid:pid_t,_ frame:CGRect) -> Bool {
        guard NSRunningApplication(processIdentifier:pid)?.bundleIdentifier == "com.trycua.driver" else { return false }
        var count:UInt32 = 0
        guard CGGetActiveDisplayList(0,nil,&count) == .success, count > 0 else { return false }
        var displays = [CGDirectDisplayID](repeating:0,count:Int(count))
        guard CGGetActiveDisplayList(count,&displays,&count) == .success,
              displays.prefix(Int(count)).contains(where:{ CGDisplayBounds($0) == frame }) else { return false }
        let policy = #"identifier "com.trycua.driver" and anchor apple generic and certificate leaf[subject.OU] = "YCK386LBJ7""#
        let flags = SecCSFlags(rawValue:0)
        var requirement:SecRequirement?, guest:SecCode?
        guard SecRequirementCreateWithString(policy as CFString,flags,&requirement) == errSecSuccess, let requirement,
              SecCodeCopyGuestWithAttributes(nil,[kSecGuestAttributePid:pid] as CFDictionary,flags,&guest) == errSecSuccess,
              let guest else { return false }
        return SecCodeCheckValidity(guest,flags,requirement) == errSecSuccess
    }

    // A batch avoids one IPC round-trip per attribute. Unsupported optional
    // attributes are absent. A timeout or any other AX failure rejects all.
    static func fields(_ element:AXUIElement,_ keys:[String],_ deadline:TimeInterval,
                               failed:(AXError) -> Void = { _ in }) -> [String:Any]? {
        let time = deadline - ProcessInfo.processInfo.systemUptime
        guard time > 0, AXUIElementSetMessagingTimeout(element,Float(min(0.015,time))) == .success else { return nil }
        var array:CFArray?
        let status = AXUIElementCopyMultipleAttributeValues(element,keys as CFArray,[],&array)
        guard status == .success else { failed(status); return nil }
        guard let values = array as? [AnyObject], values.count == keys.count else { return nil }
        var result = [String:Any]()
        for (key,value) in zip(keys,values) {
            if value is NSNull { continue }
            if CFGetTypeID(value) == AXValueGetTypeID(), AXValueGetType(value as! AXValue) == .axError {
                var error = AXError.failure
                guard AXValueGetValue(value as! AXValue,.axError,&error) else { return nil }
                guard error == .attributeUnsupported || error == .noValue else { failed(error); return nil }
            } else { result[key] = value }
        }
        return result
    }

    static func bounds(_ row:[String:Any]) -> CGRect? {
        var point = CGPoint.zero, size = CGSize.zero
        guard let p = row[kAXPositionAttribute], let s = row[kAXSizeAttribute],
              CFGetTypeID(p as CFTypeRef) == AXValueGetTypeID(), CFGetTypeID(s as CFTypeRef) == AXValueGetTypeID(),
              AXValueGetValue(p as! AXValue,.cgPoint,&point), AXValueGetValue(s as! AXValue,.cgSize,&size) else { return nil }
        return CGRect(origin:point,size:size)
    }

    // ScreenCaptureKit may attach a small nonmodal sharing indicator
    // to the selected window. It is outside the document tree. Never
    // accept the indicator as a target or allow it to overlap one.
    static func clearIndicator(_ badge:CGRect,button:CGRect,title:String,area:CGRect,target:CGRect) -> Bool {
        let content = badge.insetBy(dx:-2,dy:-2)
        return title == "WindowSharingSessionButton" && badge.width > 0 && badge.height > 0 &&
            badge.width <= 160 && badge.height <= 44 && area.contains(badge) &&
            badge.minY <= area.minY + 32 && badge.minX <= area.minX + 32 &&
            button.width > 0 && button.height > 0 && content.contains(button) &&
            !content.intersects(target)
    }

    // A transient AX transport failure invalidates the entire read. Rebind
    // from scratch once, under the original input counters and deadline.
    static func preflight(active:() -> Bool,inspect:(_ failed:(AXError) -> Void) -> Bool) -> Bool {
        var transient = false
        if inspect({ transient = $0 == .cannotComplete }) { return true }
        guard transient, active() else { return false }
        return inspect({ _ in })
    }

    static func proveIndicator(_ badge:AXUIElement,pid:pid_t,area:CGRect,target:CGRect,until:TimeInterval,
                               expected:CGRect? = nil,failed:(AXError)->Void = { _ in }) -> Bool {
        let position = [kAXPositionAttribute,kAXSizeAttribute]
        var appID:pid_t = 0
        guard AXUIElementGetPid(badge,&appID) == .success, appID == pid,
              let panel = fields(badge,position + [kAXRoleAttribute,kAXSubroleAttribute,kAXModalAttribute,
                  kAXMinimizedAttribute,kAXMainAttribute,kAXFocusedAttribute,kAXChildrenAttribute],until,failed:failed),
              panel[kAXRoleAttribute] as? String == kAXWindowRole,
              panel[kAXSubroleAttribute] as? String == kAXDialogSubrole,
              panel[kAXModalAttribute] as? Bool == false, panel[kAXMinimizedAttribute] as? Bool == false,
              panel[kAXMainAttribute] as? Bool == false, panel[kAXFocusedAttribute] as? Bool == false,
              let frame = bounds(panel), expected == nil || expected == frame,
              let items = panel[kAXChildrenAttribute] as? [AXUIElement], items.count == 1,
              AXUIElementGetPid(items[0],&appID) == .success, appID == pid,
              let child = fields(items[0],position + [kAXRoleAttribute,kAXParentAttribute,kAXTitleAttribute,
                  kAXFocusedAttribute,kAXChildrenAttribute],until,failed:failed),
              let parent = child[kAXParentAttribute], CFEqual(parent as CFTypeRef,badge),
              child[kAXRoleAttribute] as? String == kAXButtonRole,
              child[kAXFocusedAttribute] as? Bool == false,
              child[kAXChildrenAttribute] == nil || (child[kAXChildrenAttribute] as? [AXUIElement])?.isEmpty == true,
              let name = child[kAXTitleAttribute] as? String, let button = bounds(child) else { return false }
        return clearIndicator(frame,button:button,title:name,area:area,target:target)
    }

    static func sharingIndicator(_ pid:pid_t,_ expected:CGRect,_ area:CGRect) -> Bool {
        guard AXIsProcessTrusted() else { return false }
        let end = ProcessInfo.processInfo.systemUptime + 0.045
        return preflight(active:{
            ProcessInfo.processInfo.systemUptime < end && AXIsProcessTrusted() && !IsSecureEventInputEnabled() &&
            NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
        }) { failed in
            let app = AXUIElementCreateApplication(pid)
            guard let windows = fields(app,[kAXWindowsAttribute],end,failed:failed)?[kAXWindowsAttribute] as? [AXUIElement],
                  windows.count <= 64 else { return false }
            for window in windows {
                guard let geometry = fields(window,[kAXPositionAttribute,kAXSizeAttribute],end,failed:failed) else { return false }
                if bounds(geometry) == expected {
                    return proveIndicator(window,pid:pid,area:area,target:.null,until:end,expected:expected,failed:failed)
                }
            }
            return false
        }
    }

    // Resolve the actual top window before any eligibility filter. A small,
    // private or unavailable window in front never selects the one behind it.
    static func frontWindow(_ rows:[[String:Any]],pid:pid_t,
                            isCursor:(pid_t,CGRect)->Bool = cursorSurface,
                            isIndicator:(pid_t,CGRect,CGRect)->Bool = sharingIndicator) -> CGWindowID? {
        var candidate:CGRect?
        for row in rows {
            guard let layer = row[kCGWindowLayer as String] as? Int else { return nil }
            if layer != 0 { continue }
            guard let owner = row[kCGWindowOwnerPID as String] as? pid_t,
                  let number = row[kCGWindowNumber as String] as? CGWindowID, number > 0 else { return nil }
            if owner == pid {
                guard let data = row[kCGWindowBounds as String] as? NSDictionary,
                      let rect = CGRect(dictionaryRepresentation:data) else { return candidate == nil ? number : nil }
                if let badge = candidate {
                    guard rect.width >= 100, rect.height >= 64, rect.contains(badge),
                          badge.minX <= rect.minX + 32, badge.minY <= rect.minY + 32,
                          isIndicator(pid,badge,rect) else { return nil }
                    return number
                }
                if rect.width > 0, rect.height > 0, rect.width <= 160, rect.height <= 44 {
                    candidate = rect
                    continue
                }
                return number
            }
            guard row[kCGWindowName as String] as? String == "",
                  let bounds = row[kCGWindowBounds as String] as? NSDictionary,
                  let frame = CGRect(dictionaryRepresentation:bounds),
                  isCursor(owner,frame) else { return nil }
        }
        return nil
    }
    static func foreground(pid:pid_t,id:CGWindowID) -> Bool {
        guard let current = NSWorkspace.shared.frontmostApplication, current.processIdentifier == pid,
              let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],
                  kCGNullWindowID) as? [[String:Any]], frontWindow(rows,pid:pid) == id else { return false }
        return NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
    }
    private static func controlList(frontOnly:Bool = false) -> [String:Any] {
        guard !IsSecureEventInputEnabled() else { return frontOnly ? ["sensitive":true] : ["failed":true] }
        let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
        if frontOnly && !CGPreflightScreenCaptureAccess() { return ["permission":false] }
        let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],
            kCGNullWindowID) as? [[String:Any]] ?? []
        let number = front.flatMap { frontWindow(rows,pid:$0) }
        if frontOnly && number == nil { return ["windows":[]] }
        var choices = windows(target:frontOnly ? number : nil,pid:frontOnly ? front : nil,bind:frontOnly,
                              includeTitle:frontOnly,snapshot:rows)
        if let front, let number, let first = choices.firstIndex(where: {
            $0["pid"] as? pid_t == front && $0["window"] as? CGWindowID == number
        }), !IsSecureEventInputEnabled(), foreground(pid:front,id:number) {
            choices[first]["frontmost"] = true
        } else if frontOnly {
            return ["windows":[]]
        }
        return ["windows":choices]
    }

    // Failure data crossing the stream pipe is restricted to these fixed
    // codes. Never include window metadata, pixels or OS error strings.
    enum StreamChange:String,Error {
        case target, owner, title, geometry, document, access, destroyed
        case blank, suspended, stopped, streamError, badSample
        case secureInput, screenAccess, offscreen, sharing, appearance, app, appExited, appPolicy, appMissing, appMetadata, processIdentity
    }

    // A missing Launch Services record is distinct from a denied application.
    // Never discard a conflicting field just because a different field is absent.
    static func incompleteApp(original:NSDictionary?, observed:[String:Any],
                              bundle:String?, name:String?, missing:Bool) -> StreamChange {
        guard let original, original["document"] == nil,
              let expectedBundle = original["bundle"] as? String, let expectedName = original["app"] as? String,
              allowedApp(expectedBundle,expectedName),
              bundle == nil || bundle == expectedBundle, name == nil || name == expectedName,
              ["pid","window","title","x","y","width","height"].allSatisfy({ key in
                  guard let value = observed[key] as? NSObject else { return false }
                  return value.isEqual(original[key])
              }) else { return .app }
        return missing ? .appMissing : .appMetadata
    }

    private static func windows(target:CGWindowID?, pid:pid_t?, bind:Bool, includeTitle:Bool = false,
                                original:NSDictionary? = nil, snapshot:[[String:Any]]? = nil,
                                rejected:(StreamChange)->Void = { _ in }) -> [[String:Any]] {
        // Avoid enumerating every other app during each selected-window check.
        // Including a window by ID can also return off-screen windows. If the
        // on-screen flag is unavailable, retain the original visibility filter.
        let rows:[[String:Any]]
        if let snapshot {
            rows = snapshot
        } else if let target, target > 0, pid != nil,
           let subset = CGWindowListCopyWindowInfo([.optionIncludingWindow,.excludeDesktopElements],target) as? [[String:Any]],
           subset.count == 1, let row = subset.first, let visible = row[kCGWindowIsOnscreen as String] as? Bool {
            guard visible else { rejected(.offscreen); return [] }
            rows = subset
        } else {
            rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]] ?? []
        }
        var identities = [pid_t:String]()
        var results = [[String:Any]]()
        for row in rows {
            guard let id = row[kCGWindowNumber as String] as? CGWindowID, id > 0, target == nil || id == target,
                  let owner = row[kCGWindowOwnerPID as String] as? pid_t, owner > 0, pid == nil || pid == owner else { continue }
            guard row[kCGWindowLayer as String] as? Int == 0,
                  row[kCGWindowSharingState as String] as? Int == 1 else { rejected(.sharing); continue }
            guard let alpha = row[kCGWindowAlpha as String] as? Double, alpha > 0.99,
                  let bounds = row[kCGWindowBounds as String] as? NSDictionary,
                  let frame = CGRect(dictionaryRepresentation:bounds), frame.width >= 100, frame.height >= 64
                  else { rejected(.appearance); continue }
            var entry:[String:Any] = ["pid":owner,"window":id,
               "x":frame.minX,"y":frame.minY,"width":frame.width,"height":frame.height]
            if includeTitle, target != nil, pid != nil {
                entry["title"] = row[kCGWindowName as String] as? String ?? ""
            }
            let application = NSRunningApplication(processIdentifier:owner)
            if let app = application {
                guard !app.isTerminated else { rejected(.appExited); continue }
                guard app.activationPolicy == .regular else { rejected(.appPolicy); continue }
            }
            let identifier = application?.bundleIdentifier, label = application?.localizedName
            guard let app = application, let bundle = identifier, let name = label else {
                rejected(incompleteApp(original:original,observed:entry,bundle:identifier,name:label,missing:application == nil))
                continue
            }
            guard !name.isEmpty, !bundle.isEmpty, allowedApp(bundle,name) else { rejected(.app); continue }
            guard let stamp = identities[owner] ?? identity(owner,bundle) else { rejected(.processIdentity); continue }
            identities[owner] = stamp
            entry["app"] = name
            entry["bundle"] = bundle
            entry["stamp"] = stamp
            if bind, let doc = document(app,bundle,frame) { entry["document"] = doc }
            results.append(entry)
        }
        return results
    }

    // The idle monitor and the command pipe can query the same app at
    // the same instant. Serialize lookup only, never reuse a previous
    // identity, title or permission result across the two checks.
    private static let targetLock = NSLock()
    static func streamTarget(pid:pid_t, id:CGWindowID) -> [String:Any]? {
        try? checkedTarget(pid:pid,id:id).get()
    }
    typealias TargetResult = Result<[String:Any],StreamChange>

    static func checkedTarget(pid:pid_t, id:CGWindowID, original:NSDictionary? = nil) -> TargetResult {
        targetLock.lock()
        defer { targetLock.unlock() }
        return readTarget(original:original) {
            guard !IsSecureEventInputEnabled() else { return .failure(.secureInput) }
            guard CGPreflightScreenCaptureAccess() else { return .failure(.screenAccess) }
            var reason = StreamChange.target
            let found = windows(target:id,pid:pid,bind:true,includeTitle:true,original:original) { reason = $0 }
            guard found.count == 1, let row = found.first else { return .failure(reason) }
            return .success(row)
        }
    }

    // One fresh query inside the same check, never a cached identity or a
    // second action. The caller also checks the stream's invalidation state.
    static func readTarget(original:NSDictionary?, query:() -> TargetResult) -> TargetResult {
        let first = query()
        guard let original, case .failure(let reason) = first,
              reason == .appMissing || reason == .appMetadata else { return first }
        let second = query()
        if case .success(let row) = second, !original.isEqual(to:row) { return .failure(.owner) }
        return second
    }

    // Only the original binding may qualify. Never search for a replacement
    // window when metadata is incomplete, a sheet appears or the user switches.
    static func switchProof(_ original:NSDictionary,front:()->Bool,read:()->TargetResult) -> String {
        guard front() else { return "foreground" }
        switch read() {
        case .failure(let reason): return reason.rawValue
        case .success(let row):
            guard original.isEqual(to:row) else {
                if original["title"] as? String != row["title"] as? String { return "title" }
                if original["document"] as? String != row["document"] as? String { return "document" }
                if ["x","y","width","height"].contains(where:{ original[$0] as? NSNumber != row[$0] as? NSNumber }) {
                    return "geometry"
                }
                return "owner"
            }
            return front() ? "verified" : "foreground"
        }
    }

    private static func controlSource() -> [String:Any] {
        guard !IsSecureEventInputEnabled() else { return ["source":"secureInput"] }
        guard CGPreflightScreenCaptureAccess() else { return ["source":"screenAccess"] }
        let bytes = FileHandle.standardInput.readDataToEndOfFile()
        guard bytes.count <= 512*1024, let original = try? JSONSerialization.jsonObject(with:bytes) as? NSDictionary,
              let pid = original["pid"] as? pid_t, pid > 0,
              let id = original["window"] as? CGWindowID, id > 0 else { return ["failed":true] }
        let proof = switchProof(original,front:{
            foreground(pid:pid,id:id)
        },read:{
            checkedTarget(pid:pid,id:id,original:original)
        })
        if IsSecureEventInputEnabled() { return ["source":"secureInput"] }
        if !CGPreflightScreenCaptureAccess() { return ["source":"screenAccess"] }
        return ["source":proof]
    }

    // Resolve the centre in the front window without pressing anything.
    // Text descendants may cover the editor after the write.
    private static func entryElement(_ app:AXUIElement,_ role:String,_ frame:CGRect,_ deadline:TimeInterval) -> AXUIElement? {
        var hit:AXUIElement?
        guard AXUIElementCopyElementAtPosition(app,Float(frame.midX),Float(frame.midY),&hit) == .success,
              var node = hit else { return nil }
        for _ in 0...6 {
            guard let data = fields(node,[kAXRoleAttribute,kAXParentAttribute],deadline),
                  let kind = data[kAXRoleAttribute] as? String else { return nil }
            if kind == role { return node }
            guard [kAXGroupRole,kAXStaticTextRole].contains(kind), let parent = data[kAXParentAttribute],
                  CFGetTypeID(parent as CFTypeRef) == AXUIElementGetTypeID() else { return nil }
            node = parent as! AXUIElement
        }
        return nil
    }

    // Some web editors report a paragraph terminator for a blank document.
    // A newline by itself is not evidence. Require an untouched caret and
    // exactly one empty paragraph with no text, attachment or other child.
    static func blankParagraph(_ editor:[String:Any], _ paragraph:[String:Any]) -> Bool {
        func matches(_ key:String,_ length:Int) -> Bool {
            var range = CFRange()
            guard let value = editor[key], CFGetTypeID(value as CFTypeRef) == AXValueGetTypeID(),
                  AXValueGetValue(value as! AXValue,.cfRange,&range) else { return false }
            return range.location == 0 && range.length == length
        }
        return editor[kAXRoleAttribute] as? String == kAXTextAreaRole &&
            editor["AXDOMClassList"] != nil && editor[kAXValueAttribute] as? String == "\n" &&
            editor[kAXNumberOfCharactersAttribute] as? Int == 1 &&
            matches(kAXSelectedTextRangeAttribute,0) && matches(kAXVisibleCharacterRangeAttribute,1) &&
            (editor[kAXChildrenAttribute] as? [Any])?.count == 1 &&
            paragraph[kAXRoleAttribute] as? String == kAXGroupRole &&
            paragraph[kAXValueAttribute] as? String == "" &&
            paragraph[kAXNumberOfCharactersAttribute] as? Int == 0 &&
            (paragraph[kAXChildrenAttribute] as? [Any])?.isEmpty == true
    }

    // Read the editable value locally only for an explicitly bound entry.
    // Neither raw editor text nor a selected range crosses the process boundary.
    private static func entryDigest(_ element:AXUIElement,_ deadline:TimeInterval) -> String? {
        var writable:DarwinBoolean = false
        guard AXUIElementIsAttributeSettable(element,kAXValueAttribute as CFString,&writable) == .success, writable.boolValue,
              let data = fields(element,[kAXRoleAttribute,kAXValueAttribute,kAXNumberOfCharactersAttribute,
                                         kAXChildrenAttribute],deadline) else { return nil }
        let length = data[kAXNumberOfCharactersAttribute] as? Int
        var text = data[kAXValueAttribute] as? String
        if text == nil, data[kAXValueAttribute] == nil, let length, (0...500).contains(length) {
            if length == 0 { text = "" }
            else {
                var range = CFRange(location:0,length:length), raw:CFTypeRef?
                guard let input = AXValueCreate(.cfRange,&range),
                      AXUIElementCopyParameterizedAttributeValue(element,kAXStringForRangeParameterizedAttribute as CFString,
                                                                input,&raw) == .success else { return nil }
                text = raw as? String
            }
        }
        guard let text, text.utf16.count <= 500, length == nil || length == text.utf16.count else { return nil }
        if text.isEmpty, let children = data[kAXChildrenAttribute], (children as? [Any])?.isEmpty != true { return nil }
        if text == "\n" {
            let keys = [kAXRoleAttribute,kAXValueAttribute,kAXNumberOfCharactersAttribute,kAXChildrenAttribute]
            guard let editor = fields(element,keys + ["AXDOMClassList",kAXSelectedTextRangeAttribute,kAXVisibleCharacterRangeAttribute],deadline),
                  let children = editor[kAXChildrenAttribute] as? [Any], children.count == 1,
                  CFGetTypeID(children[0] as CFTypeRef) == AXUIElementGetTypeID(),
                  let group = fields(children[0] as! AXUIElement,keys + [kAXParentAttribute],deadline),
                  let parent = group[kAXParentAttribute], CFEqual(parent as CFTypeRef,element),
                  blankParagraph(editor,group) else { return nil }
            return Data(SHA256.hash(data:Data())).base64EncodedString()
        }
        return Data(SHA256.hash(data:Data(text.utf8))).base64EncodedString()
    }

    // A caption is only supporting evidence for the already identified
    // conversation pane. Never search other text or return its contents.
    static func matchesConversationTitle(_ hit:[String:Any],pid:pid_t,owner:pid_t,sameWindow:Bool,
                                         frame:CGRect,digest:String,value:()->String?) -> Bool? {
        guard pid > 0, pid == owner, sameWindow else { return nil }
        guard hit[kAXRoleAttribute] as? String == kAXStaticTextRole,
              hit[kAXSubroleAttribute] as? String != kAXSecureTextFieldSubrole,
              hit["AXHidden"] as? Bool != true, hit["AXVisible"] as? Bool != false,
              hit[kAXEnabledAttribute] as? Bool != false, hit[kAXURLAttribute] == nil,
              let actual = bounds(hit), actual.size.width > 0, actual.size.height > 0,
              actual.origin == frame.origin, actual.size == frame.size,
              let text = value(), !text.isEmpty, text.utf8.count <= 512 else { return false }
        return SHA256.hash(data:Data(text.utf8)).map { String(format:"%02x",$0) }.joined() == digest
    }

    // A web view may still answer the first hit test with its previous
    // caption. Only two consecutive reads qualify. Loss of ownership or
    // permission is terminal, even if the same window later returns.
    static func stableConversationHit(until deadline:TimeInterval,
                                        now:()->TimeInterval = { ProcessInfo.processInfo.systemUptime },
                                        wait:(TimeInterval)->Void = { Thread.sleep(forTimeInterval:$0) },
                                        read:()->Bool?) -> Bool {
        var prior = false
        for attempt in 0..<8 {
            if attempt > 0 {
                guard now() + 0.025 < deadline else { return false }
                wait(0.025)
            }
            guard now() < deadline, let matched = read(), now() <= deadline else { return false }
            if prior && matched { return true }
            prior = matched
        }
        return false
    }

    // The driver exposes AXPress on some editors but omits AXFocused.
    // Focus checks never read the value, selected range or clipboard.
    private static func fieldProof(pid:pid_t,id:CGWindowID,role:String?,frame:CGRect,entry:Bool,
                                   titleDigest:String? = nil, conversation:Bool = false) -> [String:Any] {
        guard AXIsProcessTrusted() else { return ["permission":false] }
        guard let row = streamTarget(pid:pid,id:id), foreground(pid:pid,id:id),
              let x = row["x"] as? CGFloat, let y = row["y"] as? CGFloat,
              let w = row["width"] as? CGFloat, let h = row["height"] as? CGFloat else { return ["windows":[]] }
        let area = CGRect(x:x,y:y,width:w,height:h)
        let app = AXUIElementCreateApplication(pid)
        let deadline = ProcessInfo.processInfo.systemUptime + (conversation ? 0.32 : 0.12)
        var owner:pid_t = 0
        guard role == nil || area.contains(frame), let state = fields(app,[kAXFocusedWindowAttribute,kAXFocusedUIElementAttribute],deadline),
              let raw = state[kAXFocusedWindowAttribute], CFGetTypeID(raw as CFTypeRef) == AXUIElementGetTypeID()
              else { return ["windows":[]] }
        let window = raw as! AXUIElement
        guard AXUIElementGetPid(window,&owner) == .success, owner == pid,
              let info = fields(window,[kAXRoleAttribute,kAXSubroleAttribute,kAXMinimizedAttribute,kAXModalAttribute,
                                        kAXPositionAttribute,kAXSizeAttribute],deadline),
              info[kAXRoleAttribute] as? String == kAXWindowRole, info[kAXSubroleAttribute] as? String == kAXStandardWindowSubrole,
              info[kAXMinimizedAttribute] as? Bool == false, info[kAXModalAttribute] as? Bool == false, bounds(info) == area
              else { return ["windows":[]] }
        func freshWindow() -> [String:Any]? {
            guard !IsSecureEventInputEnabled(), foreground(pid:pid,id:id),
                  var fresh = streamTarget(pid:pid,id:id), (row as NSDictionary).isEqual(to:fresh) else { return nil }
            fresh["frontmost"] = true
            return fresh
        }
        if let digest = titleDigest {
            let system = AXUIElementCreateSystemWide()
            guard role == kAXStaticTextRole, !entry,
                  AXUIElementSetMessagingTimeout(system,0.04) == .success else { return ["windows":[]] }
            let until = ProcessInfo.processInfo.systemUptime + 0.21
            let stable = stableConversationHit(until:until) {
                var hit:AXUIElement?
                guard AXIsProcessTrusted(), freshWindow() != nil,
                      AXUIElementCopyElementAtPosition(system,Float(frame.midX),Float(frame.midY),&hit) == .success,
                      let hit, AXUIElementGetPid(hit,&owner) == .success, owner == pid,
                      let data = fields(hit,[kAXRoleAttribute,kAXSubroleAttribute,kAXWindowAttribute,
                          kAXPositionAttribute,kAXSizeAttribute,kAXEnabledAttribute,kAXURLAttribute,"AXHidden","AXVisible"],until),
                      let host = data[kAXWindowAttribute], !IsSecureEventInputEnabled() else { return nil }
                return matchesConversationTitle(data,pid:pid,owner:owner,sameWindow:CFEqual(host as CFTypeRef,window),
                                                frame:frame,digest:digest) {
                    fields(hit,[kAXValueAttribute],until)?[kAXValueAttribute] as? String
                }
            }
            guard stable, var fresh = freshWindow() else { return ["windows":[]] }
            fresh["conversationTitle"] = true
            return ["windows":[fresh]]
        }
        // A window with several editors and no active caret is ambiguous.
        // Preserve that distinction from losing the authorized window.
        func noEditor() -> [String:Any] {
            guard role == nil, let fresh = freshWindow() else { return ["windows":[]] }
            return ["windows":[fresh]]
        }
        let element:AXUIElement
        if conversation {
            // A retained web document can win the first hit after the
            // pointer moves from the header. Require two consecutive hits
            // on the very same editor before reading any of its contents.
            let system = AXUIElementCreateSystemWide()
            guard entry, role == kAXTextAreaRole, AXUIElementSetMessagingTimeout(system,0.04) == .success
                else { return ["windows":[]] }
            var previous:AXUIElement?
            let stable = stableConversationHit(until:deadline) {
                guard AXIsProcessTrusted(), freshWindow() != nil else { return nil }
                guard let hit = entryElement(system,kAXTextAreaRole,frame,deadline) else {
                    previous = nil
                    return false
                }
                guard AXUIElementGetPid(hit,&owner) == .success, owner == pid,
                      let candidate = fields(hit,[kAXSubroleAttribute,kAXWindowAttribute,kAXPositionAttribute,kAXSizeAttribute],deadline),
                      candidate[kAXSubroleAttribute] as? String != kAXSecureTextFieldSubrole,
                      let host = candidate[kAXWindowAttribute], CFEqual(host as CFTypeRef,window), bounds(candidate) == frame,
                      previous.map({ CFEqual($0,hit) }) ?? true else { return nil }
                previous = hit
                return true
            }
            guard stable, let previous else { return ["windows":[]] }
            element = previous
        } else if entry {
            guard let role, let target = entryElement(app,role,frame,deadline) else { return ["windows":[]] }
            element = target
        } else {
            // Missing focus data cannot prove a press is safe for an existing selection.
            guard let focusedElement = state[kAXFocusedUIElementAttribute],
                  CFGetTypeID(focusedElement as CFTypeRef) == AXUIElementGetTypeID() else { return noEditor() }
            element = focusedElement as! AXUIElement
        }
        guard AXUIElementGetPid(element,&owner) == .success, owner == pid,
              let field = fields(element,[kAXRoleAttribute,kAXSubroleAttribute,kAXFocusedAttribute,kAXEnabledAttribute,
                                          kAXWindowAttribute,kAXPositionAttribute,kAXSizeAttribute],deadline),
              let fieldRole = field[kAXRoleAttribute] as? String, !fieldRole.isEmpty,
              field[kAXSubroleAttribute] as? String != kAXSecureTextFieldSubrole,
              let fieldBounds = bounds(field), !fieldBounds.isEmpty,
              let parent = field[kAXWindowAttribute], CFEqual(parent as CFTypeRef,window),
              entry || field[kAXFocusedAttribute] as? Bool == true else { return noEditor() }
        let matches = fieldRole == role && fieldBounds == frame
        if matches && (!entry || field[kAXEnabledAttribute] != nil) && field[kAXEnabledAttribute] as? Bool != true {
            return ["windows":[]]
        }
        if entry && !matches { return ["windows":[]] }
        let digest = entry ? entryDigest(element,deadline) : nil
        guard var fresh = freshWindow() else { return ["windows":[]] }
        if entry {
            fresh["entryDigest"] = digest
            fresh["focused"] = field[kAXFocusedAttribute] as? Bool == true &&
                state[kAXFocusedUIElementAttribute].map { CFEqual($0 as CFTypeRef,element) } == true
        } else if role == nil {
            if [kAXTextFieldRole,kAXTextAreaRole].contains(fieldRole), area.contains(fieldBounds),
               field[kAXSubroleAttribute] as? String != "AXSearchField",
               field[kAXEnabledAttribute] == nil || field[kAXEnabledAttribute] as? Bool == true {
                fresh["focusedEditor"] = ["role":fieldRole,"x":fieldBounds.minX,"y":fieldBounds.minY,
                                          "w":fieldBounds.width,"h":fieldBounds.height] as [String:Any]
            }
        } else { fresh["focused"] = matches }
        return ["windows":[fresh]]
    }

    private static func recognize(_ data:Data) -> [String:Any]? {
        guard data.count <= 4*1024*1024, let source = CGImageSourceCreateWithData(data as CFData,nil),
              let image = CGImageSourceCreateImageAtIndex(source,0,nil),
              image.width <= 1152, image.height <= 1152 else { return nil }
        let request = VNRecognizeTextRequest()
        request.revision = VNRecognizeTextRequestRevision2
        request.recognitionLanguages = ["zh-Hans","en-US"]
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        do { try VNImageRequestHandler(cgImage:image,options:[:]).perform([request]) }
        catch { return nil }
        let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator:"\n")
        // Never discard a suffix before the local sensitive-content check.
        guard text.utf16.count <= 16000 else { return nil }
        let lines = (request.results ?? []).compactMap { observation -> [String:Any]? in
            guard let candidate = observation.topCandidates(1).first else { return nil }
            let box = observation.boundingBox
            return ["text":candidate.string,"confidence":candidate.confidence,
                    "x":box.minX,"y":1-box.maxY,"w":box.width,"h":box.height]
        }
        return ["text":text,"lines":lines]
    }

    // One private pipe per active control session. Each packet is a 32-bit
    // sequence and byte count (big endian), followed by PNG in or UTF-8 out.
    // No window access, OCR result cache, or recognition mode change.
    private static func serveOCR() -> Never {
        setvbuf(stdin,nil,_IONBF,0)
        while true {
            autoreleasepool {
                var header = [UInt32](repeating:0,count:2)
                let count = header.withUnsafeMutableBytes { fread($0.baseAddress,1,8,stdin) }
                if count == 0 && feof(stdin) != 0 { exit(0) }
                let length = Int(UInt32(bigEndian:header[1]))
                guard count == 8, (8...4*1024*1024).contains(length) else { exit(1) }
                var bytes = Data(count:length)
                defer { bytes.resetBytes(in:bytes.indices) }
                guard bytes.withUnsafeMutableBytes({ fread($0.baseAddress,1,length,stdin) }) == length,
                      bytes.starts(with:[137,80,78,71,13,10,26,10]),
                      let text = recognize(bytes)?["text"] as? String else { exit(1) }
                var output = Data(text.utf8)
                defer { output.resetBytes(in:output.indices) }
                header[1] = UInt32(output.count).bigEndian
                do {
                    try FileHandle.standardOutput.write(contentsOf:header.withUnsafeBytes { Data($0) })
                    try FileHandle.standardOutput.write(contentsOf:output)
                } catch { exit(1) }
            }
        }
    }

    static func run(_ arguments:[String]) -> [String:Any] {
        if arguments == ["takeover"] { AssistInputGuard.run() }
        if arguments == ["ocr-stream"] { serveOCR() }
        if arguments == ["controlList"] { return controlList() }
        if arguments == ["controlSource"] { return controlSource() }
        if arguments == ["controlFront"] { return controlList(frontOnly:true) }
        if arguments.first == "conversationTitle" {
            guard arguments.count == 8, let pid = pid_t(arguments[1]), pid > 0,
                  let id = CGWindowID(arguments[2]), id > 0,
                  let x = Double(arguments[3]), let y = Double(arguments[4]),
                  let w = Double(arguments[5]), let h = Double(arguments[6]),
                  [x,y,w,h,x+w,y+h].allSatisfy({ Float($0).isFinite }), w > 0, h > 0,
                  arguments[7].utf8.count == 64,
                  arguments[7].utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
                  else { return ["failed":true] }
            return fieldProof(pid:pid,id:id,role:kAXStaticTextRole,frame:CGRect(x:x,y:y,width:w,height:h),
                              entry:false,titleDigest:arguments[7])
        }
        if arguments.first == "focusedEditor" {
            guard arguments.count == 3, let pid = pid_t(arguments[1]), pid > 0,
                  let id = CGWindowID(arguments[2]), id > 0 else { return ["failed":true] }
            return fieldProof(pid:pid,id:id,role:nil,frame:.null,entry:false)
        }
        if arguments.first == "fieldFocus" || arguments.first == "fieldEntry" || arguments.first == "conversationEntry" {
            guard arguments.count == 8, let pid = pid_t(arguments[1]), pid > 0, let id = CGWindowID(arguments[2]), id > 0,
                  [kAXTextAreaRole,kAXTextFieldRole,"AXSearchField"].contains(arguments[3]),
                  let x = Double(arguments[4]), let y = Double(arguments[5]), let w = Double(arguments[6]), let h = Double(arguments[7]),
                  [x,y,w,h].allSatisfy({ $0.isFinite }), w >= 4, h >= 4 else { return ["failed":true] }
            return fieldProof(pid:pid,id:id,role:arguments[3],frame:CGRect(x:x,y:y,width:w,height:h),
                              entry:arguments.first != "fieldFocus",conversation:arguments.first == "conversationEntry")
        }
        if arguments.first == "controlCheck" {
            guard arguments.count == 3, !IsSecureEventInputEnabled(),
                  let pid = pid_t(arguments[1]), pid > 0, let id = CGWindowID(arguments[2]), id > 0 else { return ["failed":true] }
            return ["windows":windows(target:id,pid:pid,bind:true)]
        }
        if arguments == ["list"] { return ["windows":windows(target:nil,pid:nil,bind:false)] }
        if arguments == ["ocr"] {
            if let result = recognize(FileHandle.standardInput.readDataToEndOfFile()) { return result }
        } else if arguments.count == 3, ["check","bind"].contains(arguments[0]),
                  let pid = pid_t(arguments[1]), pid > 0, let id = CGWindowID(arguments[2]), id > 0 {
            return ["windows":windows(target:id,pid:pid,bind:arguments[0] == "bind")]
        }
        return ["failed":true]
    }
}

// The native panel receives the mouse events before the renderer can
// shrink its window. Match one pair against HID counts, never against the
// later pointer position or the window that happens to be underneath it.
struct AssistClickGuard {
    struct Counts: Equatable {
        let down:UInt32, up:UInt32, drag:UInt32
    }
    enum Signal { case sample, approval, down, up, check }
    private enum State { case idle, waiting, physical, synthetic }
    private var state = State.idle
    private var baseline:Counts
    private var deadline:TimeInterval?
    private var pressedAt:TimeInterval?
    init(_ counts:Counts) { baseline = counts }

    mutating func accept(_ event:Signal,_ counts:Counts,now:TimeInterval) -> Bool {
        if let deadline, now > deadline { return false }
        if let pressedAt, now - pressedAt > 2 { return false }
        let down = counts.down &- baseline.down, up = counts.up &- baseline.up
        guard down <= 1, up <= down, down == 1 || counts == baseline else { return false }
        switch event {
        case .approval:
            guard state == .idle, counts == baseline else { return false }
            state = .waiting
        case .down:
            guard state == .waiting else { return false }
            // A non-HID click must never excuse a later physical click.
            state = down == 1 ? .physical : .synthetic
            pressedAt = now
            deadline = nil
        case .up:
            guard state == .physical && down == 1 && up == 1 ||
                state == .synthetic && counts == baseline else { return false }
            baseline = counts
            state = .idle
            deadline = nil
            pressedAt = nil
        case .check:
            // Even during the allowance for pipe latency, no dispatch may
            // proceed with a button held or any unmatched input.
            guard (state == .idle || state == .waiting), counts == baseline else { return false }
            state = .idle
        case .sample:
            if state == .idle || state == .synthetic { return counts == baseline }
            if (state == .waiting && down == 1 || state == .physical && up == 1), deadline == nil {
                deadline = now + 0.12
            }
        }
        return true
    }
}

// Hardware activity only. No event tap, keystroke, text or cursor history.
// A voice turn owns this process and ends the watch by closing its pipe.
private final class AssistInputGuard {
    private static let source = CGEventSourceStateID.hidSystemState
    private static func counter(_ type:CGEventType) -> UInt32 {
        CGEventSource.counterForEventType(source,eventType:type)
    }
    private static func otherActivity() -> UInt32 {
        [.keyDown,.scrollWheel,.rightMouseDown,.otherMouseDown,.rightMouseDragged,.otherMouseDragged]
            .reduce(0) { $0 &+ counter($1) }
    }
    private static func counts() -> AssistClickGuard.Counts {
        .init(down:counter(.leftMouseDown),up:counter(.leftMouseUp),drag:counter(.leftMouseDragged))
    }
    private let baseline = otherActivity()
    private var clicks = AssistClickGuard(counts())
    private func poll(_ event:AssistClickGuard.Signal = .sample) {
        guard !IsSecureEventInputEnabled(), baseline == Self.otherActivity(),
              clicks.accept(event,Self.counts(),now:ProcessInfo.processInfo.systemUptime) else {
            print("takeover")
            fflush(stdout)
            exit(0)
        }
    }
    static func run() -> Never {
        let watch = AssistInputGuard()
        let queue = DispatchQueue(label:"com.kteam.voice-input-guard")
        let timer = DispatchSource.makeTimerSource(queue:queue)
        timer.schedule(deadline:.now() + .milliseconds(12),repeating:.milliseconds(12),leeway:.milliseconds(1))
        timer.setEventHandler { watch.poll() }
        print("ready")
        fflush(stdout)
        timer.resume()
        while let line = readLine() {
            queue.sync {
                switch line {
                case "approval": watch.poll(.approval)
                case "down": watch.poll(.down)
                case "up": watch.poll(.up)
                default:
                    let fields = line.split(separator:" ").compactMap { Double($0) }
                    guard line == "check" || fields.count == 4 && fields.allSatisfy({ $0.isFinite }) &&
                          fields[2] > 0 && fields[3] > 0 else { exit(1) }
                    watch.poll(.check)
                    print("ok")
                    fflush(stdout)
                }
            }
        }
        timer.cancel()
        exit(0)
    }
}
