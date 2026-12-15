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
              SecCodeCopySigningInformation(code,SecCSFlags(rawValue:kSecCSSigningInformation),&info) == errSecSuccess,
              let dict = info as? [String:Any], let hash = dict[kSecCodeInfoUnique as String] as? Data,
              dict[kSecCodeInfoIdentifier as String] as? String == bundle else { return nil }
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

    static func voiceApp(bundle:String, name:String, parent:Bool, regular:Bool) -> [String:String] {
        if parent && bundle == "com.kteam.desktop" { return ["kind":"self"] }
        guard regular, !bundle.isEmpty, !name.isEmpty, name.utf16.count <= 128,
              name == name.trimmingCharacters(in:.whitespacesAndNewlines),
              name.rangeOfCharacter(from:.controlCharacters.union(.newlines)) == nil,
              !name.contains("/"), !name.contains("\\"), allowedApp(bundle,name),
              !["authorizationhost","coreauth","coreservicesuiagent","usernotification","systemuiserver","controlcenter","screensaver","authenticationservices","securityui","tcc.ui"].contains(where:bundle.lowercased().contains)
        else { return ["kind":"unavailable"] }
        return ["kind":"app","name":name]
    }

    // Ask only for the application receiving key events. Never enumerate
    // windows or look behind a secure prompt to infer a different app.
    private static func frontmost() -> [String:String] {
        guard !IsSecureEventInputEnabled(), let app = NSWorkspace.shared.frontmostApplication,
              !app.isTerminated, !app.isHidden, app.isFinishedLaunching,
              let bundle = app.bundleIdentifier, let name = app.localizedName
        else { return ["kind":"unavailable"] }
        return voiceApp(bundle:bundle,name:name,parent:app.processIdentifier == getppid(),regular:app.activationPolicy == .regular)
    }

    private static func windows(target:CGWindowID?, pid:pid_t?, bind:Bool) -> [[String:Any]] {
        // Never request an AX tree or read kCGWindowName during enumeration.
        let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]] ?? []
        var identities = [pid_t:String]()
        var results = [[String:Any]]()
        for row in rows {
            guard let id = row[kCGWindowNumber as String] as? CGWindowID, id > 0, target == nil || id == target,
                  let owner = row[kCGWindowOwnerPID as String] as? pid_t, owner > 0, pid == nil || pid == owner,
                  row[kCGWindowLayer as String] as? Int == 0, row[kCGWindowSharingState as String] as? Int == 1,
                  let alpha = row[kCGWindowAlpha as String] as? Double, alpha > 0.99,
                  let bounds = row[kCGWindowBounds as String] as? NSDictionary,
                  let frame = CGRect(dictionaryRepresentation:bounds), frame.width >= 100, frame.height >= 64,
                  let app = NSRunningApplication(processIdentifier:owner), app.activationPolicy == .regular,
                  let bundle = app.bundleIdentifier, let name = app.localizedName, !name.isEmpty,
                  allowedApp(bundle,name),
                  let stamp = identities[owner] ?? identity(owner,bundle) else { continue }
            identities[owner] = stamp
            var entry:[String:Any] = ["pid":owner,"window":id,"app":name,"bundle":bundle,"stamp":stamp,
               "x":frame.minX,"y":frame.minY,"width":frame.width,"height":frame.height]
            if bind, let doc = document(app,bundle) { entry["document"] = doc }
            results.append(entry)
        }
        return results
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

    static func run(_ arguments:[String]) -> [String:Any] {
        if arguments == ["frontmost"] { return frontmost() }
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
