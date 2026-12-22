import AppKit
import Carbon.HIToolbox
import CryptoKit
import Security

// The host supplies an exact spoken name, never a bundle path, URL,
// document, environment, or launch argument. All resolution stays local.
enum AssistApplication {
    enum Status:String, Error {
        case already, running, installed, activated, launched
        case notFound, ambiguous, blocked, changed, takenOver, unknown
    }

    struct App:Equatable {
        let url:URL
        let bundle:String
        let signer:String
        let hashes:[String]
        func matches(_ stamp:String) -> Bool {
            hashes.contains { stamp.hasSuffix("-" + $0) }
        }
    }
    struct Instance {
        let pid:pid_t
        let app:App
        let stamp:String
        let visible:Bool
    }
    struct Plan {
        let app:App
        let process:Instance?
        let status:Status
        let binding:String
        // An updated application may have replaced its on-disk image.
        // Only activate the verified running process in that case.
        var activateOnly:Bool {
            guard let process else { return false }
            return process.visible || !app.matches(process.stamp)
        }
        func verifies(_ pid:pid_t,_ stamp:String) -> Bool {
            if let process { return pid == process.pid && stamp == process.stamp }
            return app.matches(stamp)
        }
    }

    static func key(_ raw:String) -> String? {
        let value = raw.precomposedStringWithCompatibilityMapping.lowercased().trimmingCharacters(in:CharacterSet(charactersIn:" "))
        let safe = CharacterSet.alphanumerics.union(.nonBaseCharacters)
            .union(CharacterSet(charactersIn:" +&()-_"))
        guard (1...64).contains(value.count), value.unicodeScalars.allSatisfy(safe.contains),
              value.unicodeScalars.contains(where:CharacterSet.alphanumerics.contains),
              !value.hasPrefix("-") else { return nil }
        return value.split(separator:" ").joined(separator:" ")
    }

    // A short name must be declared by the app itself, not guessed from
    // a word, product suffix or a substring of its bundle identifier.
    static func named(_ name:String,aliases:[String]) -> Bool {
        aliases.contains { key($0) == name }
    }

    static func allowed(_ bundle:String,_ aliases:[String]) -> Bool {
        let deny = ["terminal","iterm","alacritty","wezterm","ghostty","kitty","warp-terminal","dev.warp.","tabby","termius",
                    "powershell","commandline","shell","scripteditor","automator","shortcuts","applet",
                    "keychain","password","authenticator","securityagent","systemsettings","systempreferences",
                    "installer","diskutility","screensharing","remotedesktop","console","loginwindow",
                    "终端","脚本编辑器","快捷指令","密码","钥匙串","系统设置","磁盘工具","自动操作","屏幕共享"]
        return !bundle.isEmpty && !aliases.isEmpty && aliases.allSatisfy { AssistCapture.allowedApp(bundle,$0) } &&
            !([bundle] + aliases).contains { value in
                let folded = value.precomposedStringWithCompatibilityMapping.lowercased().replacingOccurrences(of:" ",with:"")
                return deny.contains(where:folded.contains)
            }
    }

    // Copies signed by the same team with the same bundle ID represent
    // one application. Prefer its running copy, then the system install.
    static func choose(_ name:String,_ matches:[App],_ live:[Instance],front:pid_t?) throws -> Plan {
        guard let first = matches.first else { throw Status.notFound }
        guard matches.allSatisfy({ $0.bundle == first.bundle && $0.signer == first.signer }),
              live.count <= 1 else { throw Status.ambiguous }
        let process = live.first
        let app:App
        let status:Status
        if let process {
            guard let active = matches.first(where:{ $0.url == process.app.url }),
                  active.bundle == process.app.bundle, active.signer == process.app.signer,
                  process.app.matches(process.stamp) else { throw Status.changed }
            app = active
            status = process.pid == front && process.visible ? .already : .running
        } else {
            app = first
            status = .installed
        }
        let fields = [name,status.rawValue,process?.stamp ?? "",String(process?.pid ?? 0),process?.visible == true ? "visible" : "hidden"] +
            matches.flatMap { [$0.url.path,$0.bundle,$0.signer,$0.hashes.joined(separator:",")] }
        let hash = SHA256.hash(data:Data(fields.joined(separator:"\0").utf8))
        return Plan(app:app,process:process,status:status,binding:hash.map { String(format:"%02x",$0) }.joined())
    }

    private static func signature(_ code:SecStaticCode,identifier:String) throws -> (String,String) {
        let flags = SecCSFlags(rawValue:0)
        var info:CFDictionary?, requirement:SecRequirement?
        guard SecRequirementCreateWithString("anchor apple generic" as CFString,flags,&requirement) == errSecSuccess,
              let requirement,
              SecStaticCodeCheckValidity(code,SecCSFlags(rawValue:kSecCSDoNotValidateResources),requirement) == errSecSuccess,
              SecCodeCopySigningInformation(code,SecCSFlags(rawValue:kSecCSSigningInformation),&info) == errSecSuccess, let fields = info as? [String:Any],
              fields[kSecCodeInfoIdentifier as String] as? String == identifier,
              let hash = fields[kSecCodeInfoUnique as String] as? Data, !hash.isEmpty else { throw Status.blocked }
        let signer:String
        if let team = fields[kSecCodeInfoTeamIdentifier as String] as? String, !team.isEmpty {
            signer = team
        } else {
            var system:SecRequirement?
            guard SecRequirementCreateWithString("anchor apple" as CFString,flags,&system) == errSecSuccess,
                  let system, SecStaticCodeCheckValidity(code,SecCSFlags(rawValue:kSecCSDoNotValidateResources),system) == errSecSuccess
                else { throw Status.blocked }
            signer = "apple"
        }
        return (signer,hash.base64EncodedString())
    }

    private static func running(_ process:NSRunningApplication,identifier:String) throws -> Instance {
        let pid = process.processIdentifier, flags = SecCSFlags(rawValue:0)
        var guest:SecCode?, code:SecStaticCode?
        // Inspect the live guest, not the possibly updated file at its URL.
        guard process.activationPolicy == .regular, !process.isTerminated, let url = process.bundleURL,
              SecCodeCopyGuestWithAttributes(nil,[kSecGuestAttributePid:pid] as CFDictionary,flags,&guest) == errSecSuccess,
              let guest, SecCodeCheckValidity(guest,flags,nil) == errSecSuccess,
              SecCodeCopyStaticCode(guest,flags,&code) == errSecSuccess, let code,
              let stamp = AssistCapture.identity(pid,identifier) else { throw Status.blocked }
        let (signer,hash) = try signature(code,identifier:identifier)
        let app = App(url:url,bundle:identifier,signer:signer,hashes:[hash])
        return Instance(pid:pid,app:app,stamp:stamp,visible:visible(pid))
    }

    private static func signed(_ url:URL,identifier:String) throws -> App {
        // The default slice chosen by Security for a universal app can
        // differ from the slice launched by macOS. Bind the verified
        // native and translated executables, each with the same signer.
        #if arch(arm64)
        let architectures = ["arm64","x86_64"]
        #else
        let architectures = ["x86_64"]
        #endif
        let flags = SecCSFlags(rawValue:0)
        var owner:String?, hashes:[String] = []
        for architecture in architectures {
            let attrs = [kSecCodeAttributeArchitecture:architecture] as CFDictionary
            var code:SecStaticCode?
            guard SecStaticCodeCreateWithPathAndAttributes(url as CFURL,flags,attrs,&code) == errSecSuccess,
                  let code else { continue }
            let (signer,hash) = try signature(code,identifier:identifier)
            if let owner, owner != signer { throw Status.blocked }
            owner = signer
            hashes.append(hash)
        }
        guard let owner else { throw Status.blocked }
        return App(url:url,bundle:identifier,signer:owner,hashes:hashes)
    }

    private static let services = "/System/Library/CoreServices"

    private static func installed(_ name:String) throws -> [App] {
        let fm = FileManager.default
        let roots = ["/System/Applications","/System/Applications/Utilities","/Applications","/Applications/Utilities",
                     "/System/Volumes/Preboot/Cryptexes/App/System/Applications",
                     fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications").path,services]
        var result:[App] = []
        for root in roots {
            let folder = URL(fileURLWithPath:root,isDirectory:true)
            guard folder.resolvingSymlinksInPath().path == root else { continue }
            let entries:[URL]
            if root == services {
                // Never enumerate or cold-start system services. A running
                // regular GUI app can already be chosen in the app switcher.
                entries = NSWorkspace.shared.runningApplications.compactMap { process in
                    guard process.activationPolicy == .regular, let url = process.bundleURL,
                          url.deletingLastPathComponent().path == root else { return nil }
                    return url
                }
            } else {
                entries = (try? fm.contentsOfDirectory(at:folder,includingPropertiesForKeys:nil,options:.skipsHiddenFiles)) ?? []
            }
            for url in entries.filter({ $0.pathExtension == "app" }).sorted(by:{ $0.path < $1.path }) {
                guard url.resolvingSymlinksInPath().path == url.path,
                      let bundle = Bundle(url:url), let identifier = bundle.bundleIdentifier,
                      root == services || bundle.infoDictionary?["CFBundlePackageType"] as? String == "APPL" else { continue }
                let fields = ["CFBundleDisplayName","CFBundleName","CFBundleSpokenName"]
                var aliases = [url.deletingPathExtension().lastPathComponent]
                for field in fields {
                    if let value = bundle.infoDictionary?[field] as? String { aliases.append(value) }
                    if let value = bundle.object(forInfoDictionaryKey:field) as? String { aliases.append(value) }
                }
                // A command-line helper can default to English even on a
                // localized desktop. Resolve the bundle's own localized names.
                if #available(macOS 15.4, *) {
                    let languages = (Locale.preferredLanguages + ["zh-Hans"]).map { Locale.Language(identifier:$0) }
                    for field in fields {
                        let label = bundle.localizedString(forKey:field,value:nil,table:"InfoPlist",localizations:languages)
                        if label != field { aliases.append(label) }
                    }
                }
                guard named(name,aliases:aliases) else { continue }
                guard allowed(identifier,aliases),
                      let executable = bundle.executableURL,
                      executable.resolvingSymlinksInPath().path.hasPrefix(url.path + "/Contents/MacOS/"),
                      ["LSUIElement","LSBackgroundOnly"].allSatisfy({ key in
                          guard let value = bundle.infoDictionary?[key] else { return true }
                          return ["0","false","no"].contains(String(describing:value).lowercased())
                      }) else { throw Status.blocked }
                result.append(try signed(url,identifier:identifier))
            }
        }
        return result
    }

    private static func visible(_ pid:pid_t) -> Bool {
        guard let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID)
                as? [[String:Any]] else { return false }
        return rows.contains { row in
            guard row[kCGWindowOwnerPID as String] as? pid_t == pid,
                  row[kCGWindowLayer as String] as? Int == 0,
                  let data = row[kCGWindowBounds as String] as? NSDictionary,
                  let frame = CGRect(dictionaryRepresentation:data) else { return false }
            return frame.width >= 100 && frame.height >= 64 && (row[kCGWindowAlpha as String] as? Double ?? 0) > 0.99
        }
    }

    private static func resolve(_ name:String) throws -> Plan {
        let matches = try installed(name)
        guard let first = matches.first else { throw Status.notFound }
        let live = try NSRunningApplication.runningApplications(withBundleIdentifier:first.bundle).map {
            try running($0,identifier:first.bundle)
        }
        if live.isEmpty && first.url.deletingLastPathComponent().path == services { throw Status.changed }
        return try choose(name,matches,live,front:NSWorkspace.shared.frontmostApplication?.processIdentifier)
    }

    // The helper never receives keystrokes or pointer locations. Any
    // physical input between lookup and dispatch cancels the operation.
    private struct Guard {
        let parent = getppid()
        let deadline = ProcessInfo.processInfo.systemUptime + 6
        let input = counters()
        private static func counters() -> [UInt32] {
            let events:[CGEventType] = [.keyDown,.keyUp,.flagsChanged,.scrollWheel,.mouseMoved,
                .leftMouseDown,.leftMouseUp,.leftMouseDragged,.rightMouseDown,.rightMouseUp,.rightMouseDragged,
                .otherMouseDown,.otherMouseUp,.otherMouseDragged]
            return events.map { CGEventSource.counterForEventType(.hidSystemState,eventType:$0) }
        }
        var interruption:Status? {
            guard getppid() == parent, parent > 1, ProcessInfo.processInfo.systemUptime < deadline else { return .changed }
            guard AXIsProcessTrusted(), CGPreflightScreenCaptureAccess(), !IsSecureEventInputEnabled() else { return .blocked }
            guard !CGEventSource.buttonState(.hidSystemState,button:.left),
                  !CGEventSource.buttonState(.hidSystemState,button:.right),
                  !CGEventSource.buttonState(.hidSystemState,button:.center), input == Self.counters() else { return .takenOver }
            return nil
        }
    }

    // A switch-only credential has a different domain from a window's
    // capture stamp. No title, bundle, app name, document or pixels leave
    // this helper. A new host or physical input invalidates the binding.
    struct SwitchSource:Equatable {
        let pid:pid_t
        let window:CGWindowID
        let stamp:String
        init(parent:pid_t,pid:pid_t,window:CGWindowID,identity:String,input:[UInt32]) {
            self.pid = pid
            self.window = window
            let fields = [String(parent),String(pid),String(window),identity] + input.map { String($0) }
            let hash = SHA256.hash(data:Data(fields.joined(separator:"\0").utf8))
            stamp = "switch1-" + hash.map { String(format:"%02x",$0) }.joined()
        }
        var payload:[String:Any] { ["pid":pid,"window":window,"stamp":stamp] }
        func matches(_ owner:pid_t,_ id:CGWindowID,_ proof:String) -> Bool {
            owner == pid && id == window && proof == stamp
        }
    }

    static func permissionAgent(_ name:String) -> Bool {
        let key = name.lowercased().filter { $0.isLetter || $0.isNumber }
        return ["securityagent","coreauthui","authorizationhost","usernotificationcenter",
                "localauthentication","authkitui","tccagent","permissiondialog","loginwindow"].contains(where:key.contains)
    }

    static func switchWindow(_ rows:[[String:Any]],pid:pid_t,permissionOwners:Set<pid_t>,
                             all:()->[[String:Any]]?) -> CGWindowID? {
        var visible = Set<CGWindowID>(), hasWindow = false
        for row in rows {
            guard let owner = row[kCGWindowOwnerPID as String] as? pid_t, owner > 0,
                  let layer = row[kCGWindowLayer as String] as? Int,
                  let id = row[kCGWindowNumber as String] as? CGWindowID, id > 0,
                  visible.insert(id).inserted, !permissionOwners.contains(owner),
                  !permissionAgent(row[kCGWindowOwnerName as String] as? String ?? "") else { return nil }
            if owner == pid && layer == 0 { hasWindow = true }
        }
        if hasWindow { return AssistCapture.frontWindow(rows,pid:pid) }
        // An active app may keep every window off the current desktop.
        // The all-spaces inventory omits kCGWindowIsOnscreen for hidden
        // rows. Never bind to one of those windows or the app underneath.
        guard let inventory = all(), !inventory.isEmpty else { return nil }
        var complete = Set<CGWindowID>()
        for row in inventory {
            guard let owner = row[kCGWindowOwnerPID as String] as? pid_t, owner > 0,
                  let layer = row[kCGWindowLayer as String] as? Int,
                  let id = row[kCGWindowNumber as String] as? CGWindowID, id > 0,
                  complete.insert(id).inserted else { return nil }
            if owner == pid && layer == 0, let shown = row[kCGWindowIsOnscreen as String] {
                guard shown as? Bool == false else { return nil }
            }
        }
        return visible.isSubset(of:complete) ? 0 : nil
    }

    private static func switchSource(_ watch:Guard) -> SwitchSource? {
        guard watch.interruption == nil, let front = NSWorkspace.shared.frontmostApplication,
              front.activationPolicy == .regular, !front.isTerminated, !front.isHidden,
              let bundle = front.bundleIdentifier, let name = front.localizedName, !name.isEmpty,
              !permissionAgent(bundle), !permissionAgent(name) else { return nil }
        let pid = front.processIdentifier
        let host = pid == watch.parent && bundle == "com.kteam.desktop"
        guard pid > 0, host || allowed(bundle,[name]) else { return nil }
        let identity:String
        if host {
            guard let stamp = AssistCapture.identity(pid,bundle) else { return nil }
            identity = stamp
        } else {
            guard let instance = try? running(front,identifier:bundle),
                  instance.app.matches(instance.stamp) else { return nil }
            identity = instance.stamp
        }
        let agents = Set(NSWorkspace.shared.runningApplications.compactMap { app -> pid_t? in
            permissionAgent(app.bundleIdentifier ?? "") ? app.processIdentifier : nil
        })
        guard let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],
                  kCGNullWindowID) as? [[String:Any]],
              let id = switchWindow(rows,pid:pid,permissionOwners:agents,all:{
                  CGWindowListCopyWindowInfo([.optionAll,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]]
              }),
              NSWorkspace.shared.frontmostApplication?.processIdentifier == pid, !front.isTerminated,
              watch.interruption == nil else { return nil }
        return SwitchSource(parent:watch.parent,pid:pid,window:id,identity:identity,input:watch.input)
    }

    static func sourceCredential(_ args:[String],trustedParent:Bool) -> [String:Any] {
        guard trustedParent, args.isEmpty, let binding = switchSource(Guard()) else { return ["status":"blocked"] }
        return binding.payload
    }

    private static func source(_ pid:pid_t,_ id:CGWindowID,_ stamp:String,_ watch:Guard) -> Bool {
        if stamp.hasPrefix("switch1-") {
            return switchSource(watch)?.matches(pid,id,stamp) == true
        }
        // A failed original binding cannot fall back to a switch credential.
        guard id > 0, let row = AssistCapture.streamTarget(pid:pid,id:id), row["stamp"] as? String == stamp,
              let bundle = row["bundle"] as? String, let app = row["app"] as? String,
              allowed(bundle,[app]) else { return false }
        return AssistCapture.foreground(pid:pid,id:id)
    }

    static func dispatch(_ plan:Plan,binding:String,sourceCurrent:()->Bool,interruption:()->Status?,
                         issue:()->Bool,verified:()->Bool) -> Status {
        guard plan.binding == binding, sourceCurrent() else { return .changed }
        if let reason = interruption() { return reason }
        if plan.status == .already { return verified() && interruption() == nil ? .already : .changed }
        // Never re-issue a request, including one with a missing receipt.
        guard issue(), verified(), interruption() == nil else { return .unknown }
        return plan.status == .installed ? .launched : .activated
    }

    private static func execute(_ plan:Plan,binding:String,guard watch:Guard,
                                pid:pid_t,id:CGWindowID,stamp:String) -> Status {
        let app = plan.app
        var target: NSRunningApplication?
        var waiting = false
        return dispatch(plan,binding:binding,sourceCurrent:{
            guard app.url.resolvingSymlinksInPath().path == app.url.path,
                  (try? signed(app.url,identifier:app.bundle)) == app else { return false }
            let now = NSRunningApplication.runningApplications(withBundleIdentifier:app.bundle)
            if let live = plan.process {
                guard now.count == 1, let instance = now.first, instance.processIdentifier == live.pid,
                      instance.bundleURL == app.url, !instance.isTerminated,
                      AssistCapture.identity(live.pid,app.bundle) == live.stamp else { return false }
                target = instance
            } else if !now.isEmpty { return false }
            return source(pid,id,stamp,watch)
        },interruption:{ watch.interruption },issue:{
            if let process = target, plan.activateOnly {
                return process.activate(options:[.activateIgnoringOtherApps])
            }
            // For a running app with no visible window, request a standard
            // reopen (as in the Dock). Only the original PID can satisfy it.
            let config = NSWorkspace.OpenConfiguration()
            config.createsNewApplicationInstance = false
            config.allowsRunningApplicationSubstitution = false
            config.promptsUserIfNeeded = false
            config.addsToRecentItems = false
            config.activates = true
            waiting = true
            NSWorkspace.shared.openApplication(at:app.url,configuration:config) { process, error in
                DispatchQueue.main.async {
                    target = error == nil ? process : nil
                    waiting = false
                }
            }
            return true
        },verified:{
            // AppKit refreshes NSRunningApplication between run-loop turns.
            while watch.interruption == nil {
                if !waiting {
                    guard let process = target, process.bundleURL == app.url, !process.isTerminated,
                          process.bundleIdentifier == app.bundle else { return false }
                    let current = process.processIdentifier
                    if let live = plan.process, live.pid != current { return false }
                    if NSWorkspace.shared.frontmostApplication?.processIdentifier == current,
                       process.isFinishedLaunching, !process.isHidden, process.activationPolicy == .regular,
                       visible(current), let actual = AssistCapture.identity(current,app.bundle) {
                        return plan.verifies(current,actual) &&
                            NSWorkspace.shared.frontmostApplication?.processIdentifier == current
                    }
                }
                RunLoop.current.run(until:Date(timeIntervalSinceNow:0.03))
            }
            return false
        })
    }

    static func run(_ args:[String],inspect:Bool,trustedParent:Bool) -> [String:Any] {
        func report(_ status:Status) -> [String:Any] { ["status":status.rawValue] }
        guard trustedParent, args.count == (inspect ? 1 : 5), let name = key(args[0]) else { return report(.blocked) }
        let watch = Guard()
        do {
            let plan = try resolve(name)
            if inspect { return ["status":plan.status.rawValue,"binding":plan.binding] }
            guard let pid = pid_t(args[1]), pid > 0, let id = CGWindowID(args[2]),
                  id > 0 || args[3].hasPrefix("switch1-"), !args[3].isEmpty, args[3].utf8.count <= 256 else { return report(.blocked) }
            return report(execute(plan,binding:args[4],guard:watch,pid:pid,id:id,stamp:args[3]))
        } catch let status as Status { return report(status) }
        catch { return report(.blocked) }
    }
}
