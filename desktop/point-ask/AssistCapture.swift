import AppKit
import Carbon.HIToolbox
import CryptoKit
import Security
import Vision

// KTeamPoint also serves one-shot, non-interactive screen requests. No app
// delegate, clipboard, picker panel or general-purpose command is involved.
enum AssistCapture {
    private static let flags = SecCSFlags(rawValue:0)

    private static func identity(_ pid:pid_t, _ bundle:String) -> String? {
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

    private static func document(_ app:NSRunningApplication, _ bundle:String) -> String? {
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
        guard let windows = attribute(root,kAXWindowsAttribute) as? [AXUIElement], windows.count == 1,
              let window = windows.first,
              attribute(window,kAXSubroleAttribute) as? String == kAXStandardWindowSubrole,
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

    private static func allowedApp(_ bundle:String, _ name:String) -> Bool {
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

    // Resolve the actual top window before any eligibility filter. A small,
    // private or unavailable window in front never selects the one behind it.
    static func frontWindow(_ rows:[[String:Any]],pid:pid_t,
                            isCursor:(pid_t,CGRect)->Bool = cursorSurface) -> CGWindowID? {
        for row in rows {
            guard let layer = row[kCGWindowLayer as String] as? Int else { return nil }
            if layer != 0 { continue }
            guard let owner = row[kCGWindowOwnerPID as String] as? pid_t,
                  let number = row[kCGWindowNumber as String] as? CGWindowID, number > 0 else { return nil }
            if owner == pid { return number }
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
            if bind, let doc = document(app,bundle) { entry["document"] = doc }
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
        if arguments == ["controlFront"] { return controlList(frontOnly:true) }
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

// Hardware activity only. No event tap, keystroke, text or cursor history.
// A voice turn owns this process and ends the watch by closing its pipe.
private final class AssistInputGuard {
    private static let source = CGEventSourceStateID.hidSystemState
    private static func counter(_ type:CGEventType) -> UInt32 {
        CGEventSource.counterForEventType(source,eventType:type)
    }
    private static func otherActivity() -> UInt32 {
        [.keyDown,.scrollWheel,.rightMouseDown,.otherMouseDown,.leftMouseDragged,
         .rightMouseDragged,.otherMouseDragged].reduce(0) { $0 &+ counter($1) }
    }
    private let owner = getppid()
    private let baseline = otherActivity()
    private var clicks = counter(.leftMouseDown)
    private var panel:CGRect?

    // Check window ownership at the time of the click. The approval panel
    // can resize after a step arrives, so use its current floating frame.
    private func onPanel() -> Bool {
        guard let point = CGEvent(source:nil)?.location,
              let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],
                  kCGNullWindowID) as? [[String:Any]] else { return false }
        for row in rows {
            guard let layer = row[kCGWindowLayer as String] as? Int, layer >= 0,
                  let alpha = row[kCGWindowAlpha as String] as? Double, alpha > 0,
                  let bounds = row[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation:bounds), rect.contains(point) else { continue }
            guard row[kCGWindowOwnerPID as String] as? pid_t == owner else { return false }
            return layer > 0 && (panel == nil || rect.intersects(panel!))
        }
        return false
    }
    private func poll() {
        let now = Self.counter(.leftMouseDown)
        guard !IsSecureEventInputEnabled(), baseline == Self.otherActivity(),
              now == clicks || (now &- clicks == 1 && onPanel()) else {
            print("takeover")
            fflush(stdout)
            exit(0)
        }
        clicks = now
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
                let fields = line.split(separator:" ").compactMap { Double($0) }
                if fields.count == 4, fields.allSatisfy({ $0.isFinite }), fields[2] > 0, fields[3] > 0 {
                    watch.panel = CGRect(x:fields[0],y:fields[1],width:fields[2],height:fields[3])
                } else if line == "check" { watch.panel = nil }
                else { exit(1) }
                watch.poll()
                print("ok")
                fflush(stdout)
            }
        }
        timer.cancel()
        exit(0)
    }
}
