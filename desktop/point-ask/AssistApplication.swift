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

    static func named(_ name:String,aliases:[String]) -> Bool {
        aliases.contains { key($0) == name }
    }

    struct Names {
        let file:String
        let declared:[String]
        var aliases:[String] { [file] + declared }
    }

    struct NameMatch {
        let indices:[Int]
        let fullName:String?
        let suggestion:Bool

        func preview(_ plan:Plan) -> [String:Any] {
            if suggestion {
                guard let fullName else { return ["status":Status.blocked.rawValue] }
                return ["status":"suggestion","fullName":fullName]
            }
            var reply:[String:Any] = ["status":plan.status.rawValue,"binding":plan.binding]
            reply["fullName"] = fullName
            return reply
        }
    }

    // Leave ordinary screen commands to the window planner. This applies
    // only to inferred names. Exact application names still take priority.
    private static let screenTerms:Set<String> = [
        "消息","信息","会话","聊天","通讯录","联系人","通知","邮件","群聊","记录","历史","历史记录","搜索","设置",
        "文件","文件夹","目录","图片","文档","附件","视频","音频","链接","网页","网址","页面","首页",
        "菜单","按钮","侧栏","侧边栏","工具栏","输入框","窗口","新窗口","标签","标签页","面板","列表",
        "界面","详情","应用","程序","软件","助手","工具","浏览器","桌面","系统","权限","账户","账号","帮助"
    ]

    private static func pronunciation(_ name:String,withTones:Bool = false) -> String? {
        // Keep syllable boundaries and the distinction between u and ü.
        // Only the candidate search may ignore tones.
        guard let pinyin = name.applyingTransform(.mandarinToLatin,reverse:false),
              pinyin.split(separator:" ").count == name.count else { return nil }
        if withTones { return pinyin }
        let tones = CharacterSet(charactersIn:"\u{0300}\u{0301}\u{0304}\u{030C}")
        return String(pinyin.decomposedStringWithCanonicalMapping.unicodeScalars.filter { !tones.contains($0) })
    }

    // Rank across the whole inventory before validating the winning copies.
    // A renamed .app directory cannot supply a shortened or phonetic name.
    struct NameIndex {
        private let entries:[Names]
        private var exact:[String:[Int]] = [:]
        private var suffixes:[String:Set<String>] = [:]
        private var sounds:[String:Set<String>] = [:]

        private static func eligible(_ word:String) -> Bool {
            (2...8).contains(word.count) && word.unicodeScalars.allSatisfy { $0.properties.isIdeographic } &&
                !screenTerms.contains(word)
        }

        // The persistent reader indexes all names once. Single-shot checks
        // and execution prepare only what their one request can use.
        init(_ entries:[Names],only:String? = nil) {
            self.entries = entries
            for (index,entry) in entries.enumerated() {
                for alias in Set(entry.aliases.compactMap(key)) { exact[alias,default:[]].append(index) }
            }
            if let only, exact[only] != nil || !Self.eligible(only) { return }
            for label in Set(entries.flatMap(\.declared)) where (2...16).contains(label.count) && key(label) != nil {
                for length in 2...min(label.count,8) where only == nil || length == only?.count {
                    let tail = String(label.suffix(length))
                    if Self.eligible(tail) { suffixes[tail,default:[]].insert(label) }
                }
            }
            guard only.map({ suffixes[$0] == nil }) ?? true else { return }
            for (tail,labels) in suffixes {
                if let sound = pronunciation(tail) { sounds[sound,default:[]].formUnion(labels) }
            }
        }

        func match(_ name:String,inspect:Bool) throws -> NameMatch {
            if let found = exact[name] { return NameMatch(indices:found,fullName:nil,suggestion:false) }
            guard Self.eligible(name) else { throw Status.notFound }
            let literal = suffixes[name]
            let labels = literal ?? pronunciation(name).flatMap { sounds[$0] }
            guard let labels, let full = labels.first, let normalized = key(full), let copies = exact[normalized]
                else { throw Status.notFound }
            guard labels.count == 1, copies.allSatisfy({ named(normalized,aliases:entries[$0].declared) })
                else { throw Status.ambiguous }
            // Never break a tie by similarity or running state. For a unique
            // name allow one substituted character only when the entire
            // spoken name (including tones) still matches the declared tail.
            let tail = String(full.suffix(name.count))
            let hintOnly = literal == nil && !Self.sameReading(name,tail)
            guard inspect || !hintOnly else { throw Status.notFound }
            return NameMatch(indices:copies,fullName:full,suggestion:hintOnly)
        }

        private static func sameReading(_ heard:String,_ tail:String) -> Bool {
            guard zip(heard,tail).filter({ $0 != $1 }).count == 1,
                  let reading = pronunciation(heard,withTones:true) else { return false }
            return reading == pronunciation(tail,withTones:true)
        }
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

    private static let roots = ["/System/Applications","/System/Applications/Utilities","/Applications","/Applications/Utilities",
                                "/System/Volumes/Preboot/Cryptexes/App/System/Applications",
                                FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications").path,services]

    struct Modification:Equatable {
        let inode:ino_t
        let seconds:Int
        let nanos:Int
        init?(_ path:String) {
            var item = stat()
            guard lstat(path,&item) == 0 else { return nil }
            inode = item.st_ino
            seconds = item.st_mtimespec.tv_sec
            nanos = item.st_mtimespec.tv_nsec
        }
    }

    private struct Version:Equatable {
        let directories = roots.map(Modification.init)
        // Never enumerate or cold-start system services. Only index regular
        // running applications, as presented by the application switcher.
        let runningServices:[URL] = NSWorkspace.shared.runningApplications.compactMap { process in
            guard process.activationPolicy == .regular, let url = process.bundleURL,
                  url.deletingLastPathComponent().path == services else { return nil }
            return url
        }.sorted { $0.path < $1.path }
    }

    private struct Entry {
        let url:URL
        let identifier:String
        let names:Names
        let modified:Modification?
    }

    private static func inventory(_ version:Version) -> [Entry] {
        let fm = FileManager.default
        var inventory:[Entry] = []
        for root in roots {
            let folder = URL(fileURLWithPath:root,isDirectory:true)
            guard folder.resolvingSymlinksInPath().path == root else { continue }
            let entries:[URL]
            if root == services {
                entries = version.runningServices
            } else {
                entries = (try? fm.contentsOfDirectory(at:folder,includingPropertiesForKeys:nil,options:.skipsHiddenFiles)) ?? []
            }
            for url in entries.filter({ $0.pathExtension == "app" }).sorted(by:{ $0.path < $1.path }) {
                guard url.resolvingSymlinksInPath().path == url.path,
                      let bundle = Bundle(url:url), let identifier = bundle.bundleIdentifier,
                      root == services || bundle.infoDictionary?["CFBundlePackageType"] as? String == "APPL" else { continue }
                let fields = ["CFBundleDisplayName","CFBundleName","CFBundleSpokenName"]
                var aliases:[String] = []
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
                let names = Names(file:url.deletingPathExtension().lastPathComponent,declared:aliases)
                inventory.append(Entry(url:url,identifier:identifier,names:names,
                                       modified:Modification(url.appendingPathComponent("Contents/Info.plist").path)))
            }
        }
        return inventory
    }

    private struct Catalog {
        let version:Version
        let entries:[Entry]
        let index:NameIndex
        let expires:TimeInterval
        init(_ version:Version,only:String? = nil) {
            self.version = version
            entries = inventory(version)
            index = NameIndex(entries.map(\.names),only:only)
            expires = ProcessInfo.processInfo.systemUptime + 30
        }
    }

    private static func installed(_ name:String,inspect:Bool,catalog:Catalog) throws -> ([App],NameMatch) {
        let selected = try catalog.index.match(name,inspect:inspect)
        let apps = try selected.indices.map { index in
            let entry = catalog.entries[index]
            let url = entry.url, identifier = entry.identifier
            guard url.resolvingSymlinksInPath().path == url.path,
                  entry.modified == Modification(url.appendingPathComponent("Contents/Info.plist").path),
                  let bundle = Bundle(url:url), bundle.bundleIdentifier == identifier else { throw Status.changed }
            guard allowed(identifier,entry.names.aliases),
                  let executable = bundle.executableURL,
                  executable.resolvingSymlinksInPath().path.hasPrefix(url.path + "/Contents/MacOS/"),
                  ["LSUIElement","LSBackgroundOnly"].allSatisfy({ key in
                      guard let value = bundle.infoDictionary?[key] else { return true }
                      return ["0","false","no"].contains(String(describing:value).lowercased())
                  }) else { throw Status.blocked }
            return try signed(url,identifier:identifier)
        }
        return (apps,selected)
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

    private static func resolve(_ name:String,inspect:Bool,catalog:Catalog) throws -> (Plan,NameMatch) {
        let (matches,selected) = try installed(name,inspect:inspect,catalog:catalog)
        guard let first = matches.first else { throw Status.notFound }
        let live = try NSRunningApplication.runningApplications(withBundleIdentifier:first.bundle).map {
            try running($0,identifier:first.bundle)
        }
        if live.isEmpty && first.url.deletingLastPathComponent().path == services { throw Status.changed }
        let bound = selected.fullName.map { name + "\0" + $0 } ?? name
        let plan = try choose(bound,matches,live,front:NSWorkspace.shared.frontmostApplication?.processIdentifier)
        return (plan,selected)
    }

    // Queries on the index pipe are data, never helper arguments. Bound the
    // frame before parsing and reject duplicate keys and extra fields.
    static func indexName(_ line:Data) -> String? {
        guard !line.isEmpty, line.count <= 1024, !line.contains(0), line.filter({ $0 == 58 }).count == 1,
              let object = try? JSONSerialization.jsonObject(with:line) as? [String:String],
              object.count == 1, let raw = object["name"] else { return nil }
        return key(raw)
    }

    // Cache only the local name inventory. Signing, process identity,
    // visibility and foreground state are verified again on every lookup.
    // Dispatch is a separate invocation with a freshly built inventory.
    private static func query(_ line:Data,catalog:inout Catalog) -> [String:Any] {
        guard let name = indexName(line) else { return ["status":"blocked"] }
        // AppKit updates NSRunningApplication objects on a run-loop turn.
        RunLoop.current.run(until:Date(timeIntervalSinceNow:0.001))
        let version = Version()
        if catalog.version != version || ProcessInfo.processInfo.systemUptime >= catalog.expires {
            catalog = Catalog(version)
        }
        do {
            let (plan,selected) = try resolve(name,inspect:true,catalog:catalog)
            return selected.preview(plan)
        } catch let status as Status {
            if status == .changed { catalog = Catalog(Version()) }
            return ["status":status.rawValue]
        } catch { return ["status":"blocked"] }
    }

    static func serveIndex(idle:TimeInterval = 90) {
        let parent = getppid()
        guard parent > 1 else { return }
        var catalog = autoreleasepool { Catalog(Version()) }
        var line = Data(), bytes = [UInt8](repeating:0,count:2048)
        var deadline = ProcessInfo.processInfo.systemUptime + idle
        while getppid() == parent {
            let remaining = deadline - ProcessInfo.processInfo.systemUptime
            guard remaining > 0 else { return }
            var item = pollfd(fd:STDIN_FILENO,events:Int16(POLLIN),revents:0)
            let ready = Darwin.poll(&item,1,Int32(ceil(remaining * 1000)))
            if ready < 0 && errno == EINTR { continue }
            guard ready > 0, item.revents & Int16(POLLIN) != 0 else { return }
            let count = bytes.withUnsafeMutableBytes { Darwin.read(STDIN_FILENO,$0.baseAddress,$0.count) }
            if count < 0 && errno == EINTR { continue }
            guard count > 0 else { return }
            for byte in bytes.prefix(count) {
                if byte != 10 {
                    if line.count <= 1024 { line.append(byte) }
                    continue
                }
                guard getppid() == parent else { return }
                let reply = autoreleasepool { query(line,catalog:&catalog) }
                line.removeAll(keepingCapacity:true)
                guard var data = try? JSONSerialization.data(withJSONObject:reply), getppid() == parent else { return }
                data.append(10)
                do { try FileHandle.standardOutput.write(contentsOf:data) } catch { return }
                deadline = ProcessInfo.processInfo.systemUptime + idle
            }
        }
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
            let catalog = Catalog(Version(),only:name)
            let (plan,selected) = try resolve(name,inspect:inspect,catalog:catalog)
            if inspect { return selected.preview(plan) }
            guard !selected.suggestion else { return report(.blocked) }
            guard let pid = pid_t(args[1]), pid > 0, let id = CGWindowID(args[2]),
                  id > 0 || args[3].hasPrefix("switch1-"), !args[3].isEmpty, args[3].utf8.count <= 256 else { return report(.blocked) }
            return report(execute(plan,binding:args[4],guard:watch,pid:pid,id:id,stamp:args[3]))
        } catch let status as Status { return report(status) }
        catch { return report(.blocked) }
    }
}
