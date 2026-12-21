import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CoreMedia
import CryptoKit
import Darwin
import ImageIO
import ScreenCaptureKit
import VideoToolbox

// One helper per authorized window. It has no window-switch command and
// starts streaming only when the first frame is requested.
enum AssistStream {
    typealias Change = AssistCapture.StreamChange
    enum Failure:Error { case invalid }

    static func difference(_ owner:NSDictionary,_ row:[String:Any]) -> Change? {
        guard !owner.isEqual(to:row) else { return nil }
        if owner["title"] as? String != row["title"] as? String { return .title }
        if owner["document"] as? String != row["document"] as? String { return .document }
        if ["x","y","width","height"].contains(where:{ owner[$0] as? NSNumber != row[$0] as? NSNumber }) {
            return .geometry
        }
        return .owner
    }
    static let cadence = CMTime(value:1,timescale:20)
    // A read can start just after a callback. Permit a full interval and
    // one delayed update before switching to a different rasterizer.
    static var freshFrameBudget:TimeInterval { 2 * cadence.seconds + 0.010 }
    // Occluded windows may not deliver a display tick for a pending
    // action. Use the same filter's still capture immediately in that case.
    static func frameWait(video:Bool,frontmost:Bool) -> TimeInterval {
        video || frontmost ? freshFrameBudget : 0
    }
    // A clip may supply the digest of a previously accepted encoding.
    // Always reacquire and return the complete window pixels independently.
    static func videoReference(_ command:String) throws -> Data? {
        guard command.hasPrefix("video ") else { return nil }
        guard command.utf8.count == 51, command.hasSuffix("\n"),
              let reference = Data(base64Encoded:String(command.dropFirst(6).dropLast())),
              reference.count == 32, "video " + reference.base64EncodedString() + "\n" == command else {
            throw Failure.invalid
        }
        return reference
    }
    static func sameVideo(_ bytes:Data,_ reference:Data?) -> Bool {
        guard let reference else { return false }
        return SHA256.hash(data:bytes).elementsEqual(reference)
    }
    // Only an initial encode may replace the hardware session. Both attempts
    // use this request's pixels. No packet or reference survives a failure.
    struct VideoStartup {
        private var attempted = false
        mutating func encode(_ attempt:() throws -> Data, replace:() -> Bool) throws -> Data {
            let first = !attempted
            attempted = true
            do { return try attempt() }
            catch {
                guard first, replace() else { throw error }
                return try attempt()
            }
        }
    }
    static func run(_ arguments:[String]) -> Never {
        let frontOnly = arguments.count == 3 && arguments[2] == "front"
        guard #available(macOS 14.2,*), arguments.count == 2 || frontOnly,
              let pid = pid_t(arguments[0]), pid > 0,
              let id = CGWindowID(arguments[1]), id > 0 else { fail() }
        Task.detached {
            do {
                try await serve(pid:pid,id:id,frontOnly:frontOnly)
                exit(0)
            } catch let reason as Change { fail(reason) }
            catch { fail() }
        }
        dispatchMain()
    }

    private static func fail(_ reason:Change? = nil) -> Never {
        let reply = reason.map { "{\"failed\":true,\"changed\":true,\"reason\":\"\($0.rawValue)\"}\n" } ?? "{\"failed\":true}\n"
        try? FileHandle.standardOutput.write(contentsOf:Data(reply.utf8))
        exit(1)
    }

    // The host retires a stream by closing its write end. On Darwin both
    // pipes and AF_UNIX streams report POLLHUP, even with unread bytes.
    // Never read ahead into readLine's next command or change its flags.
    struct Peer {
        struct Disconnected:Error {}
        let input:Int32

        func check() throws {
            var item = pollfd(fd:input,events:Int16(POLLIN),revents:0)
            while Darwin.poll(&item,1,0) < 0 {
                if errno != EINTR { throw Disconnected() }
            }
            if input < 0 || item.revents & Int16(POLLERR | POLLHUP | POLLNVAL) != 0 { throw Disconnected() }
            // Some socket half-closes signal readability alone. A zero-byte
            // peek is EOF. ENOTSOCK is a readable, still-open pipe.
            if item.revents & Int16(POLLIN) != 0 {
                var byte:UInt8 = 0
                while true {
                    let count = recv(input,&byte,1,MSG_PEEK | MSG_DONTWAIT)
                    if count > 0 || (count < 0 && (errno == ENOTSOCK || errno == EAGAIN)) { return }
                    if count == 0 || errno != EINTR { throw Disconnected() }
                }
            }
        }

        // A frame can exceed the output pipe's capacity. Retest the peer
        // between chunks so cancellation also stops a partially sent reply.
        func send(_ data:Data,write:(Data)throws->Void = { try FileHandle.standardOutput.write(contentsOf:$0) }) throws {
            var start = data.startIndex
            while start < data.endIndex {
                try check()
                let end = min(start + 65536,data.endIndex)
                try write(data[start..<end])
                start = end
            }
        }
    }

    @available(macOS 14.2,*)
    private static func serve(pid:pid_t,id:CGWindowID,frontOnly:Bool) async throws {
        var source:WindowFeed?
        let peer = Peer(input:STDIN_FILENO)
        do {
            try await commands(pid:pid,id:id,frontOnly:frontOnly,peer:peer,source:&source)
        } catch is Peer.Disconnected {
            // No response is due. Any in-flight capture has returned.
        } catch {
            if let source { await source.stop() }
            throw error
        }
        if let source { await source.stop() }
    }

    @available(macOS 14.2,*)
    private static func commands(pid:pid_t,id:CGWindowID,frontOnly:Bool,peer:Peer,source:inout WindowFeed?) async throws {
        var owner:NSDictionary?
        var pinned:PinnedButton?
        var sectionWake:WindowFrames.SectionWake?
        var panelWake:[WindowFrames.SectionWake] = []
        while let command = readLine(strippingNewline:false) {
            let requested = mach_absolute_time()
            let wait = waitRevision(command)
            let reference = try videoReference(command)
            let video = command == "video\n" || reference != nil, prewarm = command == "prewarm\n"
            let expansion = command.hasPrefix("exp ") || command.hasPrefix("pnl ")
            let pin = command.hasPrefix("pin ") || expansion, prove = command == "prove\n", web = command.hasPrefix("web ")
            let region = command.hasPrefix("roi "), approval = command == "approval\n"
            guard command == "check\n" || command == "frame\n" || ((video || prewarm || approval) && owner != nil) ||
                  ((wait != nil || pin || prove || web || region) && owner != nil && source != nil) else { throw Failure.invalid }
            try peer.check()
            // Missing permission before binding means this transport is
            // unavailable. Losing it after binding invalidates the session.
            if owner == nil && !CGPreflightScreenCaptureAccess() { throw Failure.invalid }
            func current() throws -> [String:Any] {
                if let reason = source?.invalidation { throw reason }
                let row = try AssistCapture.checkedTarget(pid:pid,id:id,original:owner).get()
                if let owner, let reason = difference(owner,row) { throw reason }
                if frontOnly && !AssistCapture.foreground(pid:pid,id:id) { throw Change.target }
                return row
            }
            var row = try current()
            if owner == nil { owner = row as NSDictionary }
            var bytes = Data(), videoBytes = Data()
            defer {
                bytes.resetBytes(in:bytes.indices)
                videoBytes.resetBytes(in:videoBytes.indices)
            }
            // Only plain binding checks may intervene between pinning a
            // heading and the first read-only wait on this same pipe.
            if wait == nil && command != "check\n" {
                sectionWake = nil
                panelWake.removeAll()
            }
            if web {
                pinned = nil
                row["webInverse"] = PinnedButton.Target.parse(command).map {
                    PinnedButton.webInverse($0,pid:pid,row:row)
                } ?? false
            } else if pin {
                pinned = nil
                if let target = expansion ? PinnedButton.Target.section(command) : PinnedButton.Target.parse(command) {
                    if expansion, let feed = source,
                       let x = row["x"] as? CGFloat, let y = row["y"] as? CGFloat,
                       let w = row["width"] as? CGFloat, let h = row["height"] as? CGFloat {
                        let window = CGRect(x:x,y:y,width:w,height:h)
                        if target.launcher == true {
                            panelWake = feed.frames.panelWake(target.frame,window:window)
                        } else {
                            sectionWake = feed.frames.sectionWake(target.frame,window:window)
                        }
                    }
                    pinned = PinnedButton.match(target,pid:pid,row:row)
                }
                row["pinned"] = pinned != nil
            } else if prove {
                let prior = pinned
                pinned = nil
                row["proven"] = prior.map { PinnedButton.match($0.target,pid:pid,row:row,prior:$0) != nil } ?? false
            } else if command == "frame\n" || video || prewarm || approval {
                pinned = nil
                do {
                    if source == nil { source = try await WindowFeed.open(pid:pid,id:id,row:row,peer:peer) }
                    try peer.check()
                    guard let feed = source else { throw Failure.invalid }
                    if prewarm {
                        row["videoHardware"] = feed.prepareVideo()
                    } else {
                        let front = NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
                        let wait = feed.frames.waitBudget(since:requested,video:video,frontmost:front)
                        let capture = try await feed.read(since:requested,wait:wait,peer:peer,approval:approval)
                        bytes = capture.bytes
                        try peer.check()
                        if let revision = capture.revision { row["revision"] = String(revision) }
                        row["pixelWidth"] = feed.config.width
                        row["pixelHeight"] = feed.config.height
                        row["bytes"] = bytes.count
                        if video {
                            if sameVideo(bytes,reference) {
                                row["videoCached"] = true
                            } else if let reason = feed.encode(bytes,into:&videoBytes) {
                                row["videoUnavailable"] = reason
                            } else {
                                row["videoBytes"] = videoBytes.count
                                row["videoHardware"] = true
                            }
                        }
                    }
                } catch {
                    try peer.check()
                    _ = try current()
                    throw error
                }
            } else if let wait, let feed = source {
                let hint = sectionWake
                sectionWake = nil
                try feed.frames.waitForChange(since:wait,section:hint,panel:panelWake)
            }
            if let feed = source {
                try peer.check()
                // A notification is just a wakeup. Check the original
                // target again after a blocking read or wait.
                if command != "check\n" && !region {
                    _ = try current()
                }
                if let reason = feed.invalidation { throw reason }
                if region {
                    guard let target = PinnedButton.Target.parse(command),
                          let x = row["x"] as? CGFloat, let y = row["y"] as? CGFloat,
                          let w = row["width"] as? CGFloat, let h = row["height"] as? CGFloat else { throw Failure.invalid }
                    let stamp = feed.frames.disclosureStamp(target.frame,window:CGRect(x:x,y:y,width:w,height:h))
                    row["revision"] = String(stamp.full)
                    if let local = stamp.local { row["regionRevision"] = String(local) }
                } else if command != "frame\n" && !video { row["revision"] = String(feed.frames.revision) }
            }
            if command == "check\n" || region { row["webReader"] = AXIsProcessTrusted() }
            // Explicitly selected windows retain their background behavior.
            // A foreground-only session must prove the window even for pixels.
            if frontOnly {
                row["frontmost"] = true
            } else if command == "check\n" || region || pin || prove || web {
                row["frontmost"] = NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
            }
            var header = try JSONSerialization.data(withJSONObject:row,options:.withoutEscapingSlashes)
            guard header.count < 16384 else { throw Failure.invalid }
            header.append(10)
            try peer.send(header)
            try peer.send(bytes)
            try peer.send(videoBytes)
        }
    }

    // One wall-clock bound across hit testing, the complete window walk
    // and the final identity check. Section headings have a document and
    // parent to bind as well. Per-call timeouts and node caps are unchanged.
    static func buttonBudget(section:Bool) -> TimeInterval {
        section ? 0.125 : 0.065
    }

    // Toolbars can move a button horizontally and reorder siblings when
    // disclosing content. No other structural or positional change qualifies.
    struct Toolbar:Equatable {
        let frame:CGRect
        let identifier,subrole,buttonIdentifier,buttonSubrole:String?
        let roles:[String]

        func accepts(button:CGRect,original:CGRect,after:Bool) -> Bool {
            frame.contains(button) && button.width >= 4 && button.height >= 4 &&
            (after || abs(button.minX-original.minX) <= 0.000001) &&
            abs(button.minY-original.minY) <= 0.000001 &&
            abs(button.width-original.width) <= 0.000001 && abs(button.height-original.height) <= 0.000001
        }
    }

    // Keep section and launcher parent roles disjoint. A launcher has
    // to be a child of the document or its presentation group.
    static func expansionContainer(_ role:String?,launcher:Bool) -> Bool {
        launcher ? (role == "AXWebArea" || role == "AXGroup") : role == "AXHeading"
    }

    // A heading can be split by translated spans. Only fold runs of
    // space separators, never concatenate words or discard format controls.
    static func headingName(_ name:String?) -> String? {
        guard let name, name.utf8.count <= 1024 else { return nil }
        let words = name.unicodeScalars.split(whereSeparator:{ $0.properties.generalCategory == .spaceSeparator })
        return words.map { String($0) }.joined(separator:" ")
    }

    // The OS window title and the accessibility title can contain
    // different decorations. Bind both exact values across the press.
    static func headingKey(_ name:String) -> String {
        name.precomposedStringWithCompatibilityMapping.filter { !$0.isWhitespace }
    }

    static func headingWindow(_ title:String,_ accessible:String,focused:Bool) -> SHA256.Digest? {
        guard focused, !title.isEmpty, !accessible.isEmpty,
              title.utf8.count <= 4096, accessible.utf8.count <= 4096,
              let bytes = try? JSONSerialization.data(withJSONObject:[title,accessible]) else { return nil }
        return SHA256.hash(data:bytes)
    }

    static func expansionMatches(_ value:Any?,initial:Bool,after:Bool) -> Bool {
        guard let value, CFGetTypeID(value as CFTypeRef) == CFBooleanGetTypeID() else { return false }
        return value as? Bool == (after ? !initial : initial)
    }

    // Some AX clients flatten layout groups. The native reader only
    // traverses a single full-window host and groups covering the button.
    static func disclosureContainer(role:String,subrole:String?,frame:CGRect,area:CGRect,
                                    center:CGPoint,inside:Bool,childCount:Int) -> Bool {
        let plain = subrole == nil || subrole == ""
        if inside {
            return role == kAXGroupRole && (plain || subrole == "AXLandmarkBanner") &&
                   childCount > 0 && frame.contains(center)
        }
        return (role == kAXGroupRole || role == kAXScrollAreaRole) && plain &&
               childCount == 1 && frame == area
    }

    // Only a complete scan can prove a disclosure. When the first scan
    // sees the old control, wait on that button's label before walking
    // a potentially much larger tree. Replacement is just a wakeup.
    static func verifyDisclosure(scan:() -> Bool?, unchanged:() -> Bool, remaining:() -> TimeInterval,
                                 pause:(TimeInterval) -> Void) -> Bool {
        guard let first = scan() else { return false }
        if first { return true }
        for _ in 0..<5 {
            guard remaining() > 0.012 else { return false }
            if remaining() <= 0.036 || !unchanged() { break }
            pause(0.004)
        }
        return remaining() > 0.012 && scan() == true
    }

    static func waitRevision(_ command:String) -> UInt64? {
        guard command.hasPrefix("wait "), command.hasSuffix("\n"),
              let value = UInt64(command.dropFirst(5).dropLast()),
              command == "wait \(value)\n" else { return nil }
        return value
    }
}


#if KTEAM_HOST_DISCLOSURE
// Compiled only into the host add-on. The stream helper has no input
// command, no dispatch symbol, and no durable handle to an approved action.
struct HostDisclosure:Decodable {
    let pid:pid_t
    let window:CGWindowID
    let stamp,bundle,app,title:String
    let x,y,width,height:Double
    let document:String?
    fileprivate let target:PinnedButton.Target
    private static let lock = NSLock()
    private static let pairs = ["显示侧边栏":"隐藏侧边栏","隐藏侧边栏":"显示侧边栏",
                                "显示边栏":"隐藏边栏","隐藏边栏":"显示边栏"]

    static func decode(_ data:Data) -> HostDisclosure? {
        guard (1..<16384).contains(data.count),
              let raw = try? JSONSerialization.jsonObject(with:data) as? [String:Any],
              let value = try? JSONDecoder().decode(Self.self,from:data),
              let button = raw["target"] as? [String:Any], button.count == 6,
              raw.count == (value.document == nil ? 11 : 12),
              value.pid > 0, value.window > 0, !value.stamp.isEmpty,
              !value.bundle.isEmpty, !value.app.isEmpty, value.document?.isEmpty != true,
              value.width >= 100, value.height >= 64,
              [value.x,value.y,value.width,value.height].allSatisfy({ $0.isFinite }) else { return nil }
        // Both nested objects have a closed schema. Reject duplicate keys
        // even if the JSON decoder would silently retain just one value.
        var quoted = false, escaped = false, keys = 0
        for c in data {
            if escaped { escaped = false }
            else if quoted && c == 92 { escaped = true }
            else if c == 34 { quoted.toggle() }
            else if !quoted && c == 58 { keys += 1 }
        }
        let t = value.target
        guard keys == raw.count + button.count, pairs[t.label] == t.inverse,
              [t.x,t.y,t.w,t.h].allSatisfy({ $0.isFinite }),
              (4...1024).contains(t.w), (4...1024).contains(t.h),
              CGRect(x:value.x,y:value.y,width:value.width,height:value.height).contains(t.frame) else { return nil }
        return value
    }

    struct Guard {
        let front:pid_t
        let input:[UInt32]
        let deadline:TimeInterval
        private static func counters() -> [UInt32] {
            let events:[CGEventType] = [.keyDown,.keyUp,.flagsChanged,.scrollWheel,.mouseMoved,
                .leftMouseDown,.leftMouseUp,.leftMouseDragged,.rightMouseDown,.rightMouseUp,.rightMouseDragged,
                .otherMouseDown,.otherMouseUp,.otherMouseDragged]
            return events.map { CGEventSource.counterForEventType(.hidSystemState,eventType:$0) }
        }
        init?(pid:pid_t) {
            deadline = ProcessInfo.processInfo.systemUptime + 0.175
            input = Self.counters()
            guard let current = NSWorkspace.shared.frontmostApplication?.processIdentifier,
                  current > 0, current != pid else { return nil }
            front = current
        }
        var active:Bool {
            AXIsProcessTrusted() && CGPreflightScreenCaptureAccess() && !IsSecureEventInputEnabled() &&
                NSWorkspace.shared.frontmostApplication?.processIdentifier == front &&
                !CGEventSource.buttonState(.hidSystemState,button:.left) &&
                !CGEventSource.buttonState(.hidSystemState,button:.right) &&
                !CGEventSource.buttonState(.hidSystemState,button:.center) &&
                Self.counters() == input && ProcessInfo.processInfo.systemUptime < deadline
        }
    }

    var expectedOwner:NSDictionary {
        var owner:[String:Any] = ["pid":pid,"window":window,"stamp":stamp,"bundle":bundle,"app":app,
                                  "title":title,"x":x,"y":y,"width":width,"height":height]
        if let document { owner["document"] = document }
        return owner as NSDictionary
    }

    func matches(_ row:[String:Any]) -> Bool {
        expectedOwner.isEqual(to:row)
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

    func matchesButton(_ labels:[String],frame:CGRect) -> Bool {
        // Account only for the normalized-coordinate round trip.
        abs(frame.origin.x - target.x) < 1e-6 && abs(frame.origin.y - target.y) < 1e-6 &&
            abs(frame.width - target.w) < 1e-6 && abs(frame.height - target.h) < 1e-6 &&
            labels.contains(target.label) &&
            labels.allSatisfy { $0.isEmpty || $0 == target.label }
    }

    fileprivate func checked(_ gate:Guard,preflight:Bool) -> [String:Any]? {
        // As in the live stream, only an incomplete application record with
        // no conflicting field can be queried again against this exact owner.
        guard gate.active, let row = try? AssistCapture.checkedTarget(pid:pid,id:window,
              original:preflight ? expectedOwner : nil).get(),
              matches(row), gate.active else { return nil }
        return row
    }

    // A transient AX transport failure invalidates the entire read. Rebind
    // from scratch once, under the original input counters and deadline.
    static func preflight(active:() -> Bool,inspect:(_ failed:(AXError) -> Void) -> Bool) -> Bool {
        var transient = false
        if inspect({ transient = $0 == .cannotComplete }) { return true }
        guard transient, active() else { return false }
        return inspect({ _ in })
    }

    fileprivate func checkOrSubmit(_ submit:Bool) -> Bool {
        guard Self.lock.try() else { return false }
        defer { Self.lock.unlock() }
        guard let gate = Guard(pid:pid) else { return false }
        if submit {
            guard let row = checked(gate,preflight:false) else { return false }
            return PinnedButton.checkedSidebar(self,gate,row:row,submit:true)
        }
        return Self.preflight(active:{ gate.active }) { failed in
            guard let row = checked(gate,preflight:true) else { return false }
            return PinnedButton.checkedSidebar(self,gate,row:row,submit:false,failed:failed)
        }
    }
}

@_cdecl("KTeamPressDisclosure")
public func KTeamPressDisclosure(_ json:UnsafePointer<CChar>?) -> Int32 {
    checkedDisclosure(json,submit:true)
}

@_cdecl("KTeamCheckDisclosure")
public func KTeamCheckDisclosure(_ json:UnsafePointer<CChar>?) -> Int32 {
    checkedDisclosure(json,submit:false)
}

private func checkedDisclosure(_ json:UnsafePointer<CChar>?,submit:Bool) -> Int32 {
    guard let json else { return 0 }
    let count = strnlen(json,16384)
    guard count > 0, count < 16384 else { return 0 }
    return autoreleasepool {
        guard let request = HostDisclosure.decode(Data(bytes:json,count:count)) else { return 0 }
        return request.checkOrSubmit(submit) ? 1 : 0
    }
}
#endif

// One read-only budget per heading walk, shared by the hit test, the
// document scan and the closing identity checks.
struct HeadingRead {
    private var recovered = false

    enum Hit<Element> {
        case button(Element), layout(Element), refused
    }

    // A browser can answer a cold hit test with layout groups up to the
    // web area while resolving the point. No layout element can stand in
    // for a button. Every additional hit requires a fresh binding first.
    static func center<Element>(hit:() -> Hit<Element>,refresh:(Element) -> Bool,
                                remaining:() -> TimeInterval,pause:(TimeInterval) -> Void) -> Element? {
        for attempt in 0...3 {
            switch hit() {
            case .button(let button): return button
            case .refused: return nil
            case .layout(let page):
                // Four immediate requests can all hit the same layout in
                // 3 ms. Give a pending renderer a frame across the last
                // two reads. Refresh after waiting, never reuse a result.
                let delay = attempt == 0 ? 0.0 : 0.008
                guard attempt < 3, remaining() > 0.065 + delay else { return nil }
                if delay > 0 { pause(delay) }
                guard remaining() > 0.065, refresh(page) else { return nil }
            }
        }
        return nil
    }

    // The whole window must be walked, including hidden descendants. Use
    // the same three AX attributes for every node, without building a
    // per-node Swift key array and dictionary on long documents.
    static let structure = [kAXRoleAttribute,kAXSubroleAttribute,kAXChildrenAttribute] as CFArray
    typealias Node = (role:String,children:[AXUIElement])

    static func node(_ values:NSArray) -> Node? {
        func absent(_ value:Any) -> Bool {
            if value is NSNull { return true }
            guard CFGetTypeID(value as CFTypeRef) == AXValueGetTypeID(),
                  AXValueGetType(value as! AXValue) == .axError else { return false }
            var error = AXError.failure
            return AXValueGetValue(value as! AXValue,.axError,&error) &&
                (error == .attributeUnsupported || error == .noValue)
        }
        guard values.count == 3, let role = values[0] as? String, !role.isEmpty else { return nil }
        switch role {
        case "AXSheet","AXDialog","AXPopover","AXDrawer","AXSystemDialog","AXMenu": return nil
        default: break
        }
        let subrole = values[1]
        if let name = subrole as? String {
            if name == "AXSecureTextField" || name == "AXDialog" || name == "AXSystemDialog" { return nil }
        } else if !absent(subrole) { return nil }
        let children = values[2]
        if let list = children as? [AXUIElement] { return (role,list) }
        return absent(children) ? (role,[]) : nil
    }

    mutating func retry(_ status:AXError,remaining:TimeInterval) -> Bool {
        guard !recovered, status == .cannotComplete, remaining > 0.003 else { return false }
        recovered = true
        return true
    }

    // A repaint can reach the stream slightly before AXExpanded updates.
    // Only an unchanged boolean is pending. Leave room for the full scan.
    static func settled(_ first:Any?,initial:Bool,remaining:() -> TimeInterval,
                        read:() -> Any?,pause:(TimeInterval) -> Void) -> Bool {
        var current = first
        for pass in 0...3 {
            if AssistStream.expansionMatches(current,initial:initial,after:true) { return true }
            guard pass < 3, AssistStream.expansionMatches(current,initial:initial,after:false),
                  remaining() > 0.090 else { return false }
            pause(0.004)
            current = read()
        }
        return false
    }
}

// The pipe owns a single short-lived AX reference. A match can only prove
// the inverse label on this element; it confers no authority to act on it.
private struct PinnedButton {
    struct Target:Decodable {
        let x,y,w,h:Double
        let label,inverse:String
        var expanded:Bool?
        var launcher:Bool?
        var frame:CGRect { CGRect(x:x,y:y,width:w,height:h) }

        // Read-only. The same button must expose a real boolean
        // AXExpanded both before and after the authorized driver click.
        // This command never enters the host disclosure/input protocol.
        static func section(_ command:String) -> Target? {
            struct Expansion:Decodable {
                let x,y,w,h:Double
                let label:String
                let expanded:Bool
            }
            let launcher = command.hasPrefix("pnl ")
            guard launcher || command.hasPrefix("exp "), command.hasSuffix("\n"), command.utf8.count <= 1029 else { return nil }
            let encoded = String(command.dropFirst(4).dropLast())
            guard let data = Data(base64Encoded:encoded), data.base64EncodedString() == encoded,
                  let object = try? JSONSerialization.jsonObject(with:data) as? [String:Any], object.count == 6,
                  let t = try? JSONDecoder().decode(Expansion.self,from:data),
                  [t.x,t.y,t.w,t.h].allSatisfy({ $0.isFinite }),
                  (4...1024).contains(t.w), (4...1024).contains(t.h),
                  !t.label.isEmpty, t.label.utf16.count <= 160,
                  t.label == t.label.trimmingCharacters(in:.whitespacesAndNewlines),
                  t.label.rangeOfCharacter(from:.controlCharacters) == nil else { return nil }
            if launcher {
                guard !t.expanded, t.label.range(of:#"^\p{L}[\p{L}\p{M}]{1,23}$"#,options:.regularExpression) != nil else { return nil }
            }
            return Target(x:t.x,y:t.y,w:t.w,h:t.h,label:t.label,inverse:t.label,expanded:t.expanded,launcher:launcher)
        }

        static func parse(_ command:String) -> Target? {
            guard command.hasPrefix("pin ") || command.hasPrefix("web ") || command.hasPrefix("roi "),
                  command.hasSuffix("\n"), command.utf8.count <= 1029 else { return nil }
            let encoded = String(command.dropFirst(4).dropLast())
            guard let data = Data(base64Encoded:encoded), data.base64EncodedString() == encoded,
                  let object = try? JSONSerialization.jsonObject(with:data) as? [String:Any], object.count == 6,
                  let t = try? JSONDecoder().decode(Target.self,from:data),
                  [t.x,t.y,t.w,t.h].allSatisfy({ $0.isFinite }),
                  (4...1024).contains(t.w), (4...1024).contains(t.h),
                  let reverse = ["显示":"隐藏","隐藏":"显示","展开":"收起","收起":"展开"][String(t.label.prefix(2))],
                  t.inverse == reverse + String(t.label.dropFirst(2)) else { return nil }
            let suffix = t.label.dropFirst(2)
            let panel = String(suffix.first == " " ? suffix.dropFirst() : suffix)
            return ["侧边栏","边栏","工具栏","标签栏","书签栏","状态栏","路径栏","导航栏","搜索栏","地址栏",
                    "收藏栏","预览栏","目录栏","侧边面板","预览面板","检查器","缩略图"].contains(panel) ? t : nil
        }
    }

    struct Page {
        let element:AXUIElement
        let digest:SHA256.Digest
    }
    let target:Target
    let page:Page?
    let button,window:AXUIElement
    let container:AXUIElement?
    let frame:CGRect
    let actions:[String]
    let expires:TimeInterval
    var bar:AssistStream.Toolbar?
    var headingWindow:SHA256.Digest?

    // A batch avoids one IPC round-trip per attribute. Unsupported optional
    // attributes are absent. A timeout or any other AX failure rejects all.
    private static func fields(_ element:AXUIElement,_ keys:[String],_ deadline:TimeInterval,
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
                guard AXValueGetValue(value as! AXValue,.axError,&error),
                      error == .attributeUnsupported || error == .noValue else { return nil }
            } else { result[key] = value }
        }
        return result
    }

    private static func bounds(_ row:[String:Any]) -> CGRect? {
        var point = CGPoint.zero, size = CGSize.zero
        guard let p = row[kAXPositionAttribute], let s = row[kAXSizeAttribute],
              CFGetTypeID(p as CFTypeRef) == AXValueGetTypeID(), CFGetTypeID(s as CFTypeRef) == AXValueGetTypeID(),
              AXValueGetValue(p as! AXValue,.cgPoint,&point), AXValueGetValue(s as! AXValue,.cgSize,&size) else { return nil }
        return CGRect(origin:point,size:size)
    }

    private static func name(_ fields:[String:Any]) -> String? {
        for key in [kAXTitleAttribute,"AXLabel",kAXDescriptionAttribute] {
            if let text = fields[key] as? String, !text.isEmpty { return text }
        }
        return nil
    }

    // Compare the complete locator, including query and fragment. Neither
    // the document nor its digest is ever sent over the helper pipe.
    private typealias FieldReader = (AXUIElement,[String],TimeInterval) -> [String:Any]?
    private static func pageDigest(_ node:AXUIElement,_ window:AXUIElement,_ deadline:TimeInterval,
                                   _ fields:FieldReader) -> SHA256.Digest? {
        var owner:pid_t = 0, pid:pid_t = 0
        guard AXUIElementGetPid(window,&pid) == .success, AXUIElementGetPid(node,&owner) == .success, owner == pid,
              let info = fields(node,[kAXWindowAttribute,kAXURLAttribute,kAXDocumentAttribute],deadline),
              let parent = info[kAXWindowAttribute], CFEqual(parent as CFTypeRef,window) else { return nil }
        var values = [String:String]()
        for key in [kAXURLAttribute,kAXDocumentAttribute] {
            guard let raw = info[key] else { continue }
            guard let text = (raw as? String) ?? (raw as? URL)?.absoluteString,
                  !text.isEmpty, text.utf8.count <= 8192,
                  let url = URL(string:text), let scheme = url.scheme?.lowercased(),
                  (["http","https"].contains(scheme) && url.host?.isEmpty == false) ||
                    (key == kAXDocumentAttribute && url.isFileURL && !url.path.isEmpty) else { return nil }
            values[key] = text
        }
        guard !values.isEmpty, let data = try? JSONSerialization.data(withJSONObject:values,options:.sortedKeys) else { return nil }
        return SHA256.hash(data:data)
    }

    // Walk only the authorized window, never an app-wide AX tree. Count
    // duplicates conservatively, even if hidden. A partial walk cannot win.
    private static func unique(_ window:AXUIElement,_ hit:AXUIElement,_ target:Target,
                               _ label:String,_ deadline:TimeInterval,_ page:inout Page?,
                               _ fields:FieldReader,_ retry:(AXError) -> Bool) -> Bool {
        // Match the full-tree control budget for a document heading. No
        // partial scan can prove uniqueness, even when the hit was first.
        let heading = target.expanded != nil && target.launcher != true
        var todo = [(window,false)], left = heading ? 2000 : 512, matched = false, pages = 0
        var document:Page?
        let names = [kAXTitleAttribute,"AXLabel",kAXDescriptionAttribute]
        // Most nodes on a long page are text. Read names only on buttons
        // when scanning for a heading. Do not request any field values.
        let split = target.expanded == nil || heading
        let keys = [kAXRoleAttribute,kAXSubroleAttribute,kAXChildrenAttribute] + (split ? [] : names)
        func headingNode(_ element:AXUIElement) -> HeadingRead.Node? {
            let time = deadline - ProcessInfo.processInfo.systemUptime
            guard time > 0, AXUIElementSetMessagingTimeout(element,Float(min(0.015,time))) == .success else { return nil }
            var batch:CFArray?
            let status = AXUIElementCopyMultipleAttributeValues(element,HeadingRead.structure,[],&batch)
            if status != .success, retry(status) { return headingNode(element) }
            guard status == .success, let batch else { return nil }
            return HeadingRead.node(batch as NSArray)
        }
        func key(_ name:String) -> String {
            heading ? AssistStream.headingKey(name) : name.filter { !$0.isWhitespace }
        }
        let show = key(target.label), hide = key(target.inverse)
        while let (node,inPage) = todo.popLast() {
            left -= 1
            guard left >= 0 else { return false }
            let role:String, children:[AXUIElement], state:[String:Any]?
            if heading {
                guard let layout = headingNode(node) else { return false }
                role = layout.role
                children = layout.children
                state = nil
            } else {
                guard let attrs = fields(node,keys,deadline),
                      let name = attrs[kAXRoleAttribute] as? String,
                      !["AXSheet","AXDialog","AXPopover","AXDrawer","AXSystemDialog","AXMenu"].contains(name),
                      !["AXSecureTextField","AXDialog","AXSystemDialog"].contains(attrs[kAXSubroleAttribute] as? String ?? "")
                else { return false }
                role = name
                state = attrs
                if let raw = attrs[kAXChildrenAttribute] {
                    guard let list = raw as? [AXUIElement] else { return false }
                    children = list
                } else { children = [] }
            }
            if role == "AXWebArea" {
                pages += 1
                if pages == 1, let digest = pageDigest(node,window,deadline,fields) {
                    document = Page(element:node,digest:digest)
                }
            }
            if role == kAXButtonRole {
                guard let attr = (split ? fields(node,names,deadline) : state) else { return false }
                let title = name(attr), normalized = title.map(key)
                if normalized == show || normalized == hide {
                    let candidate = heading ? AssistStream.headingName(title) : title
                    guard !matched, candidate == label, CFEqual(node,hit) else { return false }
                    if inPage {
                        guard let document, pages == 1 else { return false }
                        page = document
                    }
                    matched = true
                }
            }
            guard children.count + todo.count <= left else { return false }
            let childInPage = inPage || role == "AXWebArea"
            for child in children { todo.append((child,childInPage)) }
        }
        if let page {
            guard pages == 1, pageDigest(page.element,window,deadline,fields) == page.digest else { return false }
        }
        return matched
    }

    // A full-window web view may replace the button when toggled. Resolve
    // the exact inverse from a fresh walk, without hit-testing another app
    // above this window or retaining handles for subsequent input.
    static func webInverse(_ target:Target,pid:pid_t,row:[String:Any]) -> Bool {
        webDisclosure(target,pid:pid,row:row,operation:.read)
    }

    private enum WebOperation {
        case read
        #if KTEAM_HOST_DISCLOSURE
        case sidebar(HostDisclosure,HostDisclosure.Guard,submit:Bool)
        #endif
    }

    #if KTEAM_HOST_DISCLOSURE
    static func checkedSidebar(_ request:HostDisclosure,_ gate:HostDisclosure.Guard,row:[String:Any],submit:Bool,
                               failed:(AXError) -> Void = { _ in }) -> Bool {
        webDisclosure(request.target,pid:request.pid,row:row,operation:.sidebar(request,gate,submit:submit),failed:failed)
    }
    #endif

    private static func webDisclosure(_ target:Target,pid:pid_t,row:[String:Any],operation:WebOperation,
                                      failed:(AXError) -> Void = { _ in }) -> Bool {
        let start = ProcessInfo.processInfo.systemUptime
        var deadline = start + 0.080
        #if KTEAM_HOST_DISCLOSURE
        if case let .sidebar(_,gate,_) = operation { deadline = min(start + 0.115,gate.deadline) }
        #endif
        func fields(_ element:AXUIElement,_ keys:[String],_ until:TimeInterval) -> [String:Any]? {
            PinnedButton.fields(element,keys,until,failed:failed)
        }
        func readable(_ status:AXError) -> Bool {
            guard status == .success else { failed(status); return false }
            return true
        }
        guard AXIsProcessTrusted(), !IsSecureEventInputEnabled(),
              let x = row["x"] as? CGFloat, let y = row["y"] as? CGFloat,
              let w = row["width"] as? CGFloat, let h = row["height"] as? CGFloat,
              let title = row["title"] as? String else { return false }
        let area = CGRect(x:x,y:y,width:w,height:h)
        let app = AXUIElementCreateApplication(pid)
        guard area.insetBy(dx:-0.000001,dy:-0.000001).contains(target.frame),
              let windows = fields(app,[kAXWindowsAttribute],deadline)?[kAXWindowsAttribute] as? [AXUIElement],
              !windows.isEmpty, windows.count <= 16 else { return false }
        let position = [kAXPositionAttribute,kAXSizeAttribute]
        var match:AXUIElement?, owner:pid_t = 0
        for candidate in windows {
            guard let info = fields(candidate,position + [kAXRoleAttribute,kAXSubroleAttribute,kAXTitleAttribute,
                                                          kAXModalAttribute,kAXMinimizedAttribute],deadline),
                  info[kAXModalAttribute] as? Bool == false, let rect = bounds(info) else { return false }
            if rect == area {
                guard match == nil, info[kAXTitleAttribute] as? String == title,
                      info[kAXRoleAttribute] as? String == kAXWindowRole, info[kAXSubroleAttribute] as? String == kAXStandardWindowSubrole,
                      info[kAXMinimizedAttribute] as? Bool == false else { return false }
                match = candidate
            }
        }
        guard let window = match, AXUIElementGetPid(window,&owner) == .success, owner == pid else { return false }
        #if KTEAM_HOST_DISCLOSURE
        func supportedWindows(_ list:[AXUIElement],_ until:TimeInterval) -> Bool {
            guard list.count == 1 || list.count == 2,
                  list.filter({ CFEqual($0,window) }).count == 1 else { return false }
            if list.count == 1 { return true }
            var appID:pid_t = 0
            guard let badge = list.first(where:{ !CFEqual($0,window) }),
                  AXUIElementGetPid(badge,&appID) == .success, appID == pid,
                  let panel = fields(badge,position + [kAXRoleAttribute,kAXSubroleAttribute,kAXModalAttribute,
                      kAXMinimizedAttribute,kAXMainAttribute,kAXFocusedAttribute,kAXChildrenAttribute],until),
                  panel[kAXRoleAttribute] as? String == kAXWindowRole,
                  panel[kAXSubroleAttribute] as? String == kAXDialogSubrole,
                  panel[kAXModalAttribute] as? Bool == false, panel[kAXMinimizedAttribute] as? Bool == false,
                  panel[kAXMainAttribute] as? Bool == false, panel[kAXFocusedAttribute] as? Bool == false,
                  let frame = bounds(panel),
                  let items = panel[kAXChildrenAttribute] as? [AXUIElement], items.count == 1,
                  AXUIElementGetPid(items[0],&appID) == .success, appID == pid,
                  let child = fields(items[0],position + [kAXRoleAttribute,kAXParentAttribute,kAXTitleAttribute,
                      kAXFocusedAttribute,kAXChildrenAttribute],until),
                  let parent = child[kAXParentAttribute], CFEqual(parent as CFTypeRef,badge),
                  child[kAXRoleAttribute] as? String == kAXButtonRole,
                  child[kAXFocusedAttribute] as? Bool == false,
                  child[kAXChildrenAttribute] == nil || (child[kAXChildrenAttribute] as? [AXUIElement])?.isEmpty == true,
                  let name = child[kAXTitleAttribute] as? String, let button = bounds(child) else { return false }
            return HostDisclosure.clearIndicator(frame,button:button,title:name,area:area,target:target.frame)
        }
        func soleBackgroundWindow(_ until:TimeInterval) -> Bool {
            // An app-local AXFrontmost can be true for both windows after
            // background navigation. Check the system focus independently.
            let system = AXUIElementCreateSystemWide()
            var focusedPID:pid_t = 0
            var currentFocus:CFTypeRef?
            guard AXUIElementSetMessagingTimeout(system,0.015) == .success,
                  readable(AXUIElementCopyAttributeValue(system,kAXFocusedApplicationAttribute as CFString,&currentFocus)),
                  let focus = currentFocus, CFGetTypeID(focus) == AXUIElementGetTypeID(),
                  AXUIElementGetPid(focus as! AXUIElement,&focusedPID) == .success,
                  focusedPID > 0, focusedPID != pid,
                  NSWorkspace.shared.frontmostApplication?.processIdentifier == focusedPID,
                  NSRunningApplication(processIdentifier:pid)?.isActive == false,
                  let current = fields(app,[kAXWindowsAttribute],until),
                  let windows = current[kAXWindowsAttribute] as? [AXUIElement], supportedWindows(windows,until),
                  let state = fields(window,position + [kAXRoleAttribute,kAXSubroleAttribute,kAXTitleAttribute,
                                                         kAXModalAttribute,kAXMinimizedAttribute],until),
                  state[kAXModalAttribute] as? Bool == false, state[kAXMinimizedAttribute] as? Bool == false,
                  state[kAXRoleAttribute] as? String == kAXWindowRole,
                  state[kAXSubroleAttribute] as? String == kAXStandardWindowSubrole,
                  state[kAXTitleAttribute] as? String == title, bounds(state) == area else { return false }
            return true
        }
        if case .sidebar = operation {
            guard supportedWindows(windows,deadline), soleBackgroundWindow(deadline) else { return false }
        }
        #endif
        let old = target.label.filter { !$0.isWhitespace }, new = target.inverse.filter { !$0.isWhitespace }
        let structure = [kAXRoleAttribute,kAXSubroleAttribute,kAXChildrenAttribute]
        let names = [kAXTitleAttribute,"AXLabel",kAXDescriptionAttribute]
        let site = position + [kAXWindowAttribute,kAXIdentifierAttribute,kAXSubroleAttribute,"AXHidden","AXVisible"]
        func visible(_ attrs:[String:Any],container:Bool = false) -> Bool {
            guard let parent = attrs[kAXWindowAttribute], CFEqual(parent as CFTypeRef,window),
                  attrs["AXHidden"] as? Bool != true, attrs["AXVisible"] as? Bool != false else { return false }
            guard attrs[kAXIdentifierAttribute] == nil || attrs[kAXIdentifierAttribute] as? String == "" else { return false }
            return container || attrs[kAXSubroleAttribute] == nil || attrs[kAXSubroleAttribute] as? String == ""
        }
        let maxHostDepth = 8, maxPageDepth = 12
        // Re-read only the selected ancestry, in both directions. A
        // replaced wrapper or a sibling page cannot prove the change.
        func validPath(_ path:[AXUIElement],page:AXUIElement,hit:AXUIElement) -> Bool {
            guard let index = path.firstIndex(where:{ CFEqual($0,page) }),
                  index <= maxHostDepth, path.count - index - 1 <= maxPageDepth else { return false }
            var previous = window
            let center = CGPoint(x:target.frame.midX,y:target.frame.midY)
            for (i,node) in path.enumerated() {
                let next = i+1 < path.count ? path[i+1] : hit
                guard let info = fields(node,site+[kAXParentAttribute,kAXRoleAttribute,kAXChildrenAttribute],deadline),
                      let role = info[kAXRoleAttribute] as? String,
                      let parent = info[kAXParentAttribute], CFEqual(parent as CFTypeRef,previous),
                      let children = info[kAXChildrenAttribute] as? [AXUIElement],
                      children.contains(where:{ CFEqual($0,next) }),
                      visible(info,container:i != index), let frame = bounds(info) else { return false }
                if i == index {
                    guard role == "AXWebArea", frame == area else { return false }
                } else {
                    guard info[kAXSubroleAttribute] == nil || info[kAXSubroleAttribute] is String,
                          AssistStream.disclosureContainer(role:role,subrole:info[kAXSubroleAttribute] as? String,
                            frame:frame,area:area,center:center,inside:i > index,childCount:children.count) else { return false }
                }
                previous = node
            }
            return true
        }
        var previous:AXUIElement?
        var left = 512
        // Only a complete walk with the original, unchanged control may
        // request one further read. A failed or ambiguous walk returns nil.
        func scan() -> Bool? {
            guard AXIsProcessTrusted(), !IsSecureEventInputEnabled() else { return nil }
            var todo:[(AXUIElement,[AXUIElement]?)] = [(window,[])]
            var root = true
            var page:AXUIElement?, hit:AXUIElement?, label:String?, path:[AXUIElement]?
            while let (node,ancestors) = todo.popLast() {
                left -= 1
                guard left >= 0, AXUIElementGetPid(node,&owner) == .success, owner == pid,
                      let state = fields(node,structure,deadline), let role = state[kAXRoleAttribute] as? String,
                      !["AXSheet","AXDialog","AXPopover","AXDrawer","AXSystemDialog","AXMenu"].contains(role),
                      !["AXSecureTextField","AXDialog","AXSystemDialog"].contains(state[kAXSubroleAttribute] as? String ?? "")
                else { return nil }
                if role == "AXWebArea" {
                    guard page == nil, let ancestors, ancestors.count <= maxHostDepth else { return nil }
                    page = node
                } else if role == kAXButtonRole {
                    guard let info = fields(node,names,deadline) else { return nil }
                    #if KTEAM_HOST_DISCLOSURE
                    if case .sidebar = operation {
                        // A second title or label must not conceal another
                        // candidate, even on a hidden or disabled button.
                        for key in names {
                            guard let value = info[key] else { continue }
                            guard let text = value as? String else { return nil }
                            let normalized = text.filter { !$0.isWhitespace }
                            if (normalized == old || normalized == new) && text != name(info) { return nil }
                        }
                    }
                    #endif
                    if let text = name(info) {
                        let normalized = text.filter { !$0.isWhitespace }
                        if normalized == old || normalized == new {
                            guard let ancestors, hit == nil, text == target.label || text == target.inverse else { return nil }
                            path = ancestors
                            hit = node
                            label = text
                        }
                    }
                }
                if let raw = state[kAXChildrenAttribute] {
                    guard let children = raw as? [AXUIElement], children.count + todo.count <= left else { return nil }
                    // Stop retaining deep or non-layout paths, but still
                    // inspect every descendant for duplicates and dialogs.
                    var chain:[AXUIElement]?
                    if root { chain = [] }
                    else if let ancestors, ancestors.count < maxHostDepth + 1 + maxPageDepth,
                            role == kAXGroupRole || role == kAXScrollAreaRole || role == "AXWebArea" {
                        chain = ancestors + [node]
                    }
                    for child in children { todo.append((child,chain)) }
                }
                root = false
            }
            guard let page, let hit, let label, let path, let container = path.last,
                  validPath(path,page:page,hit:hit),
                  let attrs = fields(hit,site + names + [kAXEnabledAttribute,kAXParentAttribute,kAXRoleAttribute],deadline),
                  visible(attrs), attrs[kAXEnabledAttribute] as? Bool == true, attrs[kAXRoleAttribute] as? String == kAXButtonRole,
                  let parent = attrs[kAXParentAttribute], CFEqual(parent as CFTypeRef,container),
                  name(attrs) == label, let rect = bounds(attrs), area.contains(rect),
                  rect.width >= 4, rect.height >= 4,
                  abs(rect.midX-target.frame.midX) <= 0.000001, abs(rect.midY-target.frame.midY) <= 0.000001,
                  abs(rect.width*target.h-rect.height*target.w) <= 0.000001,
                  max(abs(rect.width-target.w),abs(rect.height-target.h)) <= 4.000001,
                  min(rect.width,target.w)*8 + 0.000001 >= max(rect.width,target.w)*7 else { return nil }
            var raw:CFArray?
            guard readable(AXUIElementCopyActionNames(hit,&raw)),
                  let actions = raw as? [String], actions.contains(kAXPressAction),
                  AXIsProcessTrusted(), !IsSecureEventInputEnabled(),
                  ProcessInfo.processInfo.systemUptime < deadline else { return nil }
            #if KTEAM_HOST_DISCLOSURE
            if case let .sidebar(request,gate,submit) = operation {
                // Scaling is a read-only allowance for an inverse animation.
                // A press requires the original exact target and a fresh check
                // of both window bindings immediately before the only write.
                guard label == target.label, request.matchesButton(names.compactMap { attrs[$0] as? String },frame:rect),
                      request.checked(gate,preflight:!submit) != nil,
                      soleBackgroundWindow(gate.deadline),
                      let last = fields(hit,site + names + [kAXEnabledAttribute,kAXParentAttribute,kAXRoleAttribute],gate.deadline),
                      visible(last), last[kAXEnabledAttribute] as? Bool == true,
                      last[kAXRoleAttribute] as? String == kAXButtonRole,
                      let parent = last[kAXParentAttribute], CFEqual(parent as CFTypeRef,container),
                      let lastFrame = bounds(last),
                      request.matchesButton(names.compactMap { last[$0] as? String },frame:lastFrame),
                      AXUIElementGetPid(hit,&owner) == .success, owner == pid,
                      AXUIElementSetMessagingTimeout(hit,0.060) == .success, gate.active else { return nil }
                // No handle survives the read-only eligibility check. An
                // actual submission repeats this walk under a new gate.
                guard submit else { return true }
                return AXUIElementPerformAction(hit,kAXPressAction as CFString) == .success
            }
            #endif
            if label == target.label { previous = hit }
            return label == target.inverse
        }
        #if KTEAM_HOST_DISCLOSURE
        if case .sidebar = operation { return scan() == true }
        #endif
        return AssistStream.verifyDisclosure(scan:scan,unchanged:{
            guard let previous, AXIsProcessTrusted(), !IsSecureEventInputEnabled(),
                  let attrs = fields(previous,names,deadline) else { return false }
            return name(attrs) == target.label
        },remaining:{ deadline - ProcessInfo.processInfo.systemUptime },pause:{ Thread.sleep(forTimeInterval:$0) })
    }

    // Hit-testing a background window can select an overlying application.
    // Rebuild its two-level tree instead, on both sides of the driver ACK.
    // This path can only return a read-only receipt for a direct toolbar button.
    private static func toolbar(_ target:Target,pid:pid_t,area:CGRect,title:String,
                                prior:PinnedButton?,deadline:TimeInterval) -> PinnedButton? {
        let app = AXUIElementCreateApplication(pid)
        guard let windows = fields(app,[kAXWindowsAttribute],deadline)?[kAXWindowsAttribute] as? [AXUIElement],
              !windows.isEmpty, windows.count <= 16 else { return nil }
        let position = [kAXPositionAttribute,kAXSizeAttribute]
        var selected:AXUIElement?, owner:pid_t = 0
        for item in windows {
            guard let state = fields(item,position + [kAXRoleAttribute,kAXSubroleAttribute,kAXTitleAttribute,
                                                        kAXModalAttribute,kAXMinimizedAttribute],deadline),
                  state[kAXModalAttribute] as? Bool == false, let frame = bounds(state) else { return nil }
            if frame == area {
                guard selected == nil, state[kAXTitleAttribute] as? String == title,
                      state[kAXRoleAttribute] as? String == kAXWindowRole, state[kAXSubroleAttribute] as? String == kAXStandardWindowSubrole,
                      state[kAXMinimizedAttribute] as? Bool == false else { return nil }
                selected = item
            }
        }
        guard let window = selected, AXUIElementGetPid(window,&owner) == .success, owner == pid,
              let children = fields(window,[kAXChildrenAttribute],deadline)?[kAXChildrenAttribute] as? [AXUIElement],
              children.count <= 128 else { return nil }
        let forbidden = ["AXSecureTextField","AXSheet","AXDialog","AXSystemDialog","AXPopover","AXDrawer","AXMenu","AXWindow","AXHelpTag"]
        let expected = prior == nil ? target.label : target.inverse
        let labels = [target.label,target.inverse].map { $0.filter { !$0.isWhitespace } }
        let names = [kAXTitleAttribute,"AXLabel",kAXDescriptionAttribute]
        let keys = [kAXRoleAttribute,kAXSubroleAttribute]
        var parent:AXUIElement?, hit:AXUIElement?, roles = [String](), remaining = 256
        // Count even hidden duplicates, including controls outside the bar.
        func role(_ node:AXUIElement,_ attributes:[String:Any],inBar:Bool) -> String? {
            remaining -= 1
            guard remaining >= 0, let kind = attributes[kAXRoleAttribute] as? String,
                  !forbidden.contains(kind), !forbidden.contains(attributes[kAXSubroleAttribute] as? String ?? "") else { return nil }
            if kind == kAXButtonRole {
                guard let info = fields(node,names,deadline) else { return nil }
                if let text = name(info), labels.contains(text.filter({ !$0.isWhitespace })) {
                    guard hit == nil, inBar, text == expected else { return nil }
                    hit = node
                }
            }
            return kind
        }
        for child in children {
            guard let info = fields(child,keys + [kAXChildrenAttribute],deadline),
                  let kind = role(child,info,inBar:false) else { return nil }
            let inBar = kind == kAXToolbarRole
            if inBar {
                guard parent == nil else { return nil }
                parent = child
            }
            guard let raw = info[kAXChildrenAttribute] else { continue }
            guard let descendants = raw as? [AXUIElement], descendants.count <= remaining else { return nil }
            for node in descendants {
                guard let data = fields(node,keys,deadline), let kind = role(node,data,inBar:inBar),
                      kind != kAXToolbarRole else { return nil }
                if inBar { roles.append(kind) }
            }
        }
        let binding = keys + position + [kAXParentAttribute,kAXWindowAttribute,kAXIdentifierAttribute,"AXVisible","AXHidden"]
        func valid(_ node:AXUIElement,_ attrs:[String:Any],_ container:AXUIElement) -> Bool {
            guard AXUIElementGetPid(node,&owner) == .success, owner == pid,
                  let host = attrs[kAXWindowAttribute], CFEqual(host as CFTypeRef,window),
                  let direct = attrs[kAXParentAttribute], CFEqual(direct as CFTypeRef,container),
                  attrs["AXHidden"] as? Bool != true, attrs["AXVisible"] as? Bool != false else { return false }
            return [kAXIdentifierAttribute,kAXSubroleAttribute].allSatisfy { attrs[$0] == nil || attrs[$0] is String }
        }
        guard let bar = parent, let button = hit, let attrs = fields(bar,binding,deadline),
              attrs[kAXRoleAttribute] as? String == kAXToolbarRole, valid(bar,attrs,window),
              let rect = bounds(attrs), area.contains(rect),
              let state = fields(button,binding + names + [kAXEnabledAttribute],deadline),
              state[kAXRoleAttribute] as? String == kAXButtonRole, valid(button,state,bar),
              state[kAXEnabledAttribute] as? Bool == true, name(state) == expected,
              let frame = bounds(state) else { return nil }
        let site = AssistStream.Toolbar(frame:rect,identifier:attrs[kAXIdentifierAttribute] as? String,
            subrole:attrs[kAXSubroleAttribute] as? String,buttonIdentifier:state[kAXIdentifierAttribute] as? String,
            buttonSubrole:state[kAXSubroleAttribute] as? String,roles:roles.sorted())
        var raw:CFArray?
        guard site.accepts(button:frame,original:target.frame,after:prior != nil),
              AXUIElementCopyActionNames(button,&raw) == .success, let actions = raw as? [String],
              actions.contains(kAXPressAction), AXIsProcessTrusted(), !IsSecureEventInputEnabled(),
              ProcessInfo.processInfo.systemUptime < deadline else { return nil }
        if let prior {
            guard prior.bar == site, let previous = prior.container, CFEqual(previous,bar),
                  CFEqual(prior.window,window), CFEqual(prior.button,button), prior.actions == actions else { return nil }
        }
        return PinnedButton(target:target,page:nil,button:button,window:window,container:bar,
                            frame:frame,actions:actions,expires:deadline+4,bar:site)
    }

    static func match(_ target:Target,pid:pid_t,row:[String:Any],prior:PinnedButton? = nil) -> PinnedButton? {
        let now = ProcessInfo.processInfo.systemUptime
        let deadline = now + AssistStream.buttonBudget(section:target.expanded != nil)
        guard AXIsProcessTrusted(), !IsSecureEventInputEnabled(), prior.map({now < $0.expires}) ?? true,
              let x = row["x"] as? CGFloat, let y = row["y"] as? CGFloat,
              let w = row["width"] as? CGFloat, let h = row["height"] as? CGFloat,
              let title = row["title"] as? String else { return nil }
        let area = CGRect(x:x,y:y,width:w,height:h)
        guard area.insetBy(dx:-0.000001,dy:-0.000001).contains(target.frame) else { return nil }
        if target.expanded == nil, prior == nil || prior?.bar != nil {
            if let front = NSWorkspace.shared.frontmostApplication?.processIdentifier, front != pid {
                return toolbar(target,pid:pid,area:area,title:title,prior:prior,deadline:deadline)
            }
            if prior != nil { return nil }
        }
        let app = AXUIElementCreateApplication(pid)
        let heading = target.expanded != nil && target.launcher != true
        var owner:pid_t = 0
        var read = HeadingRead()
        func retry(_ status:AXError) -> Bool {
            heading && read.retry(status,remaining:deadline - ProcessInfo.processInfo.systemUptime) &&
                AXIsProcessTrusted() && !IsSecureEventInputEnabled() &&
                NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
        }
        func fields(_ element:AXUIElement,_ keys:[String],_ until:TimeInterval) -> [String:Any]? {
            var status = AXError.success
            let values = PinnedButton.fields(element,keys,until,failed:{ status = $0 })
            guard values == nil, retry(status) else { return values }
            return PinnedButton.fields(element,keys,until)
        }
        var pendingPage:Page?, pendingWindow:AXUIElement?
        func refreshLayout(_ node:AXUIElement) -> Bool {
            guard heading, AXIsProcessTrusted(), !IsSecureEventInputEnabled(),
                  NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
                  let focus = fields(app,[kAXFocusedWindowAttribute],deadline)?[kAXFocusedWindowAttribute],
                  CFGetTypeID(focus as CFTypeRef) == AXUIElementGetTypeID() else { return false }
            let window = focus as! AXUIElement
            guard let state = fields(window,[kAXRoleAttribute,kAXSubroleAttribute,kAXModalAttribute,
                                             kAXMinimizedAttribute,kAXPositionAttribute,kAXSizeAttribute],deadline),
                  state[kAXRoleAttribute] as? String == kAXWindowRole,
                  state[kAXSubroleAttribute] as? String == kAXStandardWindowSubrole,
                  state[kAXModalAttribute] as? Bool == false, state[kAXMinimizedAttribute] as? Bool == false,
                  bounds(state) == area, AXUIElementGetPid(window,&owner) == .success, owner == pid,
                  let digest = pageDigest(node,window,deadline,fields) else { return false }
            if let prior {
                guard CFEqual(prior.window,window), let page = prior.page,
                      CFEqual(page.element,node), page.digest == digest else { return false }
            }
            if let pendingPage, let pendingWindow {
                return CFEqual(pendingWindow,window) && CFEqual(pendingPage.element,node) && pendingPage.digest == digest
            }
            pendingWindow = window
            pendingPage = Page(element:node,digest:digest)
            return true
        }
        func centerHit() -> HeadingRead.Hit<AXUIElement> {
            let remaining = deadline - ProcessInfo.processInfo.systemUptime
            var leaf:AXUIElement?
            guard remaining > 0, AXUIElementSetMessagingTimeout(app,Float(min(0.015,remaining))) == .success else { return .refused }
            let status = AXUIElementCopyElementAtPosition(app,Float(target.frame.midX),Float(target.frame.midY),&leaf)
            if status != .success, retry(status) { return centerHit() }
            guard status == .success, var node = leaf else { return .refused }
            var layoutOnly = heading
            for _ in 0...4 {
                guard let attrs = fields(node,[kAXRoleAttribute,kAXParentAttribute],deadline),
                      let role = attrs[kAXRoleAttribute] as? String else { return .refused }
                if role == kAXButtonRole { return .button(node) }
                if layoutOnly, role == "AXWebArea" { return .layout(node) }
                guard [kAXImageRole,kAXStaticTextRole,kAXGroupRole].contains(role),
                      let parent = attrs[kAXParentAttribute], CFGetTypeID(parent as CFTypeRef) == AXUIElementGetTypeID() else { return .refused }
                layoutOnly = layoutOnly && role == kAXGroupRole
                node = parent as! AXUIElement
            }
            return .refused
        }
        func hit() -> AXUIElement? {
            HeadingRead.center(hit:centerHit,refresh:refreshLayout,
                               remaining:{ deadline - ProcessInfo.processInfo.systemUptime },
                               pause:{ Thread.sleep(forTimeInterval:$0) })
        }
        guard let button = hit() else { return nil }
        let label = prior == nil ? target.label : target.inverse
        let position = [kAXPositionAttribute,kAXSizeAttribute]
        let sectionKeys:[String] = target.expanded == nil ? [] : [kAXParentAttribute,kAXExpandedAttribute]
        let buttonKeys = position + [kAXRoleAttribute,kAXTitleAttribute,"AXLabel",kAXDescriptionAttribute,
                                     kAXWindowAttribute,kAXEnabledAttribute,"AXHidden","AXVisible"] + sectionKeys
        func readButton() -> [String:Any]? {
            guard AXUIElementGetPid(button,&owner) == .success, owner == pid,
                  let attrs = fields(button,buttonKeys,deadline),
                  attrs[kAXRoleAttribute] as? String == kAXButtonRole,
                  (heading ? AssistStream.headingName(name(attrs)) : name(attrs)) == label,
                  attrs[kAXEnabledAttribute] as? Bool == true, attrs["AXHidden"] as? Bool != true,
                  attrs["AXVisible"] as? Bool != false else { return nil }
            return attrs
        }
        guard let attrs = readButton(), let frame = bounds(attrs), area.contains(frame),
              abs(frame.minX-target.x) <= 0.000001, abs(frame.minY-target.y) <= 0.000001,
              abs(frame.width-target.w) <= 0.000001, abs(frame.height-target.h) <= 0.000001,
              let raw = attrs[kAXWindowAttribute], CFGetTypeID(raw as CFTypeRef) == AXUIElementGetTypeID() else { return nil }
        let window = raw as! AXUIElement
        var container:AXUIElement?
        if let initial = target.expanded {
            guard let parent = attrs[kAXParentAttribute], CFGetTypeID(parent as CFTypeRef) == AXUIElementGetTypeID() else { return nil }
            let node = parent as! AXUIElement
            if heading, let prior {
                guard CFEqual(prior.button,button), CFEqual(prior.window,window), prior.frame == frame,
                      let previous = prior.container, CFEqual(previous,node),
                      HeadingRead.settled(attrs[kAXExpandedAttribute],initial:initial,
                        remaining:{ deadline - ProcessInfo.processInfo.systemUptime },read:{
                            guard AXIsProcessTrusted(), !IsSecureEventInputEnabled(),
                                  NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
                                  let current = hit(), CFEqual(current,button),
                                  let fresh = readButton(), bounds(fresh) == frame,
                                  let host = fresh[kAXWindowAttribute], CFEqual(host as CFTypeRef,window),
                                  let container = fresh[kAXParentAttribute], CFEqual(container as CFTypeRef,node)
                            else { return nil }
                            return fresh[kAXExpandedAttribute]
                        },pause:{ Thread.sleep(forTimeInterval:$0) }) else { return nil }
            } else if !AssistStream.expansionMatches(attrs[kAXExpandedAttribute],initial:initial,after:prior != nil) {
                return nil
            }
            guard AXUIElementGetPid(node,&owner) == .success, owner == pid,
                  let row = fields(node,[kAXRoleAttribute,kAXChildrenAttribute,kAXWindowAttribute,
                                         "AXHidden","AXVisible",kAXEnabledAttribute],deadline),
                  AssistStream.expansionContainer(row[kAXRoleAttribute] as? String,launcher:target.launcher == true),
                  row["AXHidden"] as? Bool != true, row["AXVisible"] as? Bool != false,
                  row[kAXEnabledAttribute] as? Bool != false, let host = row[kAXWindowAttribute],
                  CFEqual(host as CFTypeRef,window), let children = row[kAXChildrenAttribute] as? [AXUIElement],
                  children.filter({ CFEqual($0,button) }).count == 1 else { return nil }
            if let prior {
                guard let previous = prior.container, CFEqual(node,previous) else { return nil }
            }
            container = node
        }
        var names:CFArray?
        guard AXUIElementCopyActionNames(button,&names) == .success, let actions = names as? [String], actions.contains(kAXPressAction),
              AXUIElementGetPid(window,&owner) == .success, owner == pid else { return nil }
        if let prior {
            guard CFEqual(prior.button,button), CFEqual(prior.window,window),
                  prior.frame == frame, prior.actions == actions else { return nil }
        }
        guard let windows = fields(app,[kAXWindowsAttribute],deadline)?[kAXWindowsAttribute] as? [AXUIElement],
              !windows.isEmpty, windows.count <= 16 else { return nil }
        var bound = false
        var headingWindow:SHA256.Digest?
        func focusedHeading(_ accessible:String) -> SHA256.Digest? {
            guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
                  let focused = fields(app,[kAXFocusedWindowAttribute],deadline)?[kAXFocusedWindowAttribute],
                  CFEqual(focused as CFTypeRef,window) else { return nil }
            return AssistStream.headingWindow(title,accessible,focused:true)
        }
        for candidate in windows {
            guard let info = fields(candidate,position + [kAXRoleAttribute,kAXSubroleAttribute,kAXTitleAttribute,
                                                          kAXModalAttribute,kAXMinimizedAttribute],deadline),
                  info[kAXModalAttribute] as? Bool == false, let rect = bounds(info) else { return nil }
            if rect == area {
                guard !bound, CFEqual(candidate,window), let accessible = info[kAXTitleAttribute] as? String,
                      info[kAXRoleAttribute] as? String == kAXWindowRole, info[kAXSubroleAttribute] as? String == kAXStandardWindowSubrole,
                      info[kAXMinimizedAttribute] as? Bool == false else { return nil }
                if heading {
                    guard let digest = focusedHeading(accessible),
                          prior == nil || prior?.headingWindow == digest else { return nil }
                    if accessible != title {
                        // Different decorations require an unambiguous join
                        // between the focused AX window and the selected CG ID.
                        guard let number = row["window"] as? CGWindowID,
                              let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]] else { return nil }
                        let candidates = rows.filter { info in
                            guard info[kCGWindowOwnerPID as String] as? pid_t == pid,
                                  info[kCGWindowLayer as String] as? Int == 0,
                                  let rect = info[kCGWindowBounds as String] as? NSDictionary else { return false }
                            return CGRect(dictionaryRepresentation:rect) == area
                        }
                        guard candidates.count == 1, candidates[0][kCGWindowNumber as String] as? CGWindowID == number else { return nil }
                    }
                    headingWindow = digest
                } else if accessible != title { return nil }
                bound = true
            }
        }
        var page:Page?
        guard bound, unique(window,button,target,label,deadline,&page,fields,retry), (container == nil || page != nil),
              AXIsProcessTrusted(), !IsSecureEventInputEnabled(),
              ProcessInfo.processInfo.systemUptime < deadline else { return nil }
        if let pendingPage {
            guard let pendingWindow, CFEqual(pendingWindow,window), let page,
                  CFEqual(pendingPage.element,page.element), pendingPage.digest == page.digest else { return nil }
        }
        if let prior {
            switch (prior.page,page) {
            case (nil,nil): break
            case let (old?,new?) where CFEqual(old.element,new.element) && old.digest == new.digest: break
            default: return nil
            }
        }
        if let headingWindow {
            guard let accessible = fields(window,[kAXTitleAttribute],deadline)?[kAXTitleAttribute] as? String,
                  focusedHeading(accessible) == headingWindow,
                  ProcessInfo.processInfo.systemUptime < deadline else { return nil }
        }
        return PinnedButton(target:target,page:page,button:button,window:window,container:container,
                            frame:frame,actions:actions,expires:now+5,headingWindow:headingWindow)
    }
}

// Keep the last complete surface, never an accumulated queue. An idle
// notification can attest that the prior surface is still current, but
// receiving an old, delayed callback cannot satisfy a newer request.
// SCStream, the AX observer and the pipe share this one condition.
@available(macOS 14.2,*)
final class WindowFrames:NSObject,SCStreamOutput,SCStreamDelegate,@unchecked Sendable {
    private let lock = NSCondition()
    private var image:CVPixelBuffer?
    private var observed:UInt64 = 0
    private var stopped:AssistStream.Change?
    private var closed:Bool { stopped != nil }
    var invalidation:AssistStream.Change? {
        lock.lock()
        defer { lock.unlock() }
        return stopped
    }
    private var generation = UInt64.random(in:0...UInt64.max)
    private var dirty = false
    private var digest:SHA256.Digest?
    // A short-lived fence for a speculative AX read only. Compare every
    // delivered frame, including a transient change that then reverts. No
    // pixels, hashes or AX handles leave the helper for this check.
    private struct Region {
        let target,window,rect:CGRect
        let size:CGSize
        let digest:SHA256.Digest
        let expires:TimeInterval
        let id = UInt64.random(in:0...UInt64.max)
    }
    private var region:Region?
    private var observing = false

    func observingWindow(_ active:Bool) {
        lock.lock()
        observing = active
        region = nil
        lock.unlock()
    }

    func disclosureStamp(_ target:CGRect,window:CGRect) -> (full:UInt64,local:UInt64?) {
        lock.lock()
        defer { lock.unlock() }
        if dirty { compare(image) }
        guard observing, !closed, let image, window.width > 0, window.height > 0,
              !target.isEmpty, window.contains(target) else { region = nil; return (generation,nil) }
        let now = ProcessInfo.processInfo.systemUptime
        if let region, region.target == target, region.window == window, region.expires > now {
            return (generation,region.id)
        }
        region = nil
        let size = CGSize(width:CVPixelBufferGetWidth(image),height:CVPixelBufferGetHeight(image))
        // Include the entire button and the adjacent eight points. Round
        // outward on all displays, including windows with negative origins.
        let box = target.insetBy(dx:-8,dy:-8).intersection(window)
        let sx = size.width / window.width, sy = size.height / window.height
        let rect = CGRect(x:(box.minX-window.minX)*sx,y:(box.minY-window.minY)*sy,
                          width:box.width*sx,height:box.height*sy).integral.intersection(CGRect(origin:.zero,size:size))
        guard let hash = WindowPixels.digest(image,in:rect) else { return (generation,nil) }
        let fresh = Region(target:target,window:window,rect:rect,size:size,digest:hash,expires:now+0.19)
        region = fresh
        return (generation,fresh.id)
    }

    private func checkRegion(_ buffer:CVPixelBuffer?) {
        guard let region else { return }
        guard let buffer, ProcessInfo.processInfo.systemUptime < region.expires,
              CVPixelBufferGetWidth(buffer) == Int(region.size.width),
              CVPixelBufferGetHeight(buffer) == Int(region.size.height),
              WindowPixels.digest(buffer,in:region.rect) == region.digest else {
            self.region = nil
            return
        }
    }

    // Compare only on demand. Idle callbacks, row padding and duplicate
    // complete frames must not keep a static window busy.
    private func compare(_ buffer:CVPixelBuffer?) {
        let current = buffer.flatMap(WindowPixels.digest)
        if current == nil || digest != current { generation &+= 1 }
        digest = current
        dirty = false
    }

    var revision:UInt64 {
        lock.lock()
        defer { lock.unlock() }
        if dirty { compare(image) }
        return generation
    }

    func sampled(_ buffer:CVPixelBuffer,since requested:UInt64) throws -> UInt64? {
        lock.lock()
        defer { lock.unlock() }
        if let stopped { throw stopped }
        if buffer !== image {
            // A fresh stream frame may have raced a still capture. Don't
            // stamp the older image with a newer event's generation.
            guard image == nil || observed < requested else { return nil }
            image = nil
            region = nil
            compare(buffer)
        } else if dirty { compare(image) }
        return generation
    }

    func notifyChange() {
        lock.lock()
        defer { lock.unlock() }
        guard !closed else { return }
        region = nil
        generation &+= 1
        lock.broadcast()
    }

    // An AX notification can be the button entering its pressed state.
    // For a disclosure, watch the content just below the heading instead.
    // This hint never crosses the pipe, supplies a token or proves a result.
    struct SectionWake {
        fileprivate let rect:CGRect
        fileprivate let size:CGSize
        fileprivate let digest:SHA256.Digest
        fileprivate let expires:TimeInterval

        func changed(_ image:CVPixelBuffer?,now:TimeInterval = ProcessInfo.processInfo.systemUptime) -> Bool? {
            guard now < expires, let image,
                  CVPixelBufferGetWidth(image) == Int(size.width), CVPixelBufferGetHeight(image) == Int(size.height),
                  let current = WindowPixels.digest(image,in:rect) else { return nil }
            return current != digest
        }
    }

    func sectionWake(_ heading:CGRect,window:CGRect) -> SectionWake? {
        lock.lock()
        defer { lock.unlock() }
        guard !closed, let image, !heading.isEmpty, !window.isEmpty, window.contains(heading) else { return nil }
        let band = CGRect(x:heading.minX+heading.width/8,y:heading.maxY+max(4,heading.height/8),
                          width:heading.width*0.75,height:heading.height*0.75)
        guard window.contains(band) else { return nil }
        let size = CGSize(width:CVPixelBufferGetWidth(image),height:CVPixelBufferGetHeight(image))
        let sx = size.width/window.width, sy = size.height/window.height
        let rect = CGRect(x:(band.minX-window.minX)*sx,y:(band.minY-window.minY)*sy,
                          width:band.width*sx,height:band.height*sy).integral
        guard rect.minY >= (heading.maxY-window.minY)*sy,
              let digest = WindowPixels.digest(image,in:rect) else { return nil }
        return SectionWake(rect:rect,size:size,digest:digest,expires:ProcessInfo.processInfo.systemUptime+1.35)
    }

    // An implicit launcher can open in any direction. Sample outside its
    // pressed/highlighted area while the web view mounts. A pulse is only
    // a scheduling hint for a fresh tree, never a successful receipt.
    func panelWake(_ button:CGRect,window:CGRect) -> [SectionWake] {
        lock.lock()
        defer { lock.unlock() }
        guard !closed, let image, !button.isEmpty, window.contains(button) else { return [] }
        let size = CGSize(width:CVPixelBufferGetWidth(image),height:CVPixelBufferGetHeight(image))
        let sx = size.width/window.width, sy = size.height/window.height
        let site = CGRect(x:(button.minX-window.minX)*sx,y:(button.minY-window.minY)*sy,
                          width:button.width*sx,height:button.height*sy)
        let extent = CGRect(origin:.zero,size:size)
        let expires = ProcessInfo.processInfo.systemUptime+1.35
        return [(0,-1),(0,1),(-1,0),(1,0)].compactMap { x,y in
            let rect = site.offsetBy(dx:CGFloat(x)*site.width*2,dy:CGFloat(y)*site.height*2).integral
            guard extent.contains(rect), !rect.intersects(site),
                  let digest = WindowPixels.digest(image,in:rect) else { return nil }
            return SectionWake(rect:rect,size:size,digest:digest,expires:expires)
        }
    }

    func waitForChange(since revision:UInt64,section:SectionWake? = nil,panel:[SectionWake] = []) throws {
        let deadline = Date(timeIntervalSinceNow:section == nil ? 0.060 : 0.090)
        lock.lock()
        defer { lock.unlock() }
        while !closed {
            if let changed = section?.changed(image) {
                if changed { break }
            } else if panel.isEmpty || panel.contains(where:{ $0.changed(image) != false }) {
                if dirty { compare(image) }
                if generation != revision { break }
            }
            if !lock.wait(until:deadline) { break }
        }
        if let stopped { throw stopped }
    }

    var active:Bool {
        lock.lock()
        defer { lock.unlock() }
        return !closed
    }

    func invalidate(_ reason:AssistStream.Change) {
        lock.lock()
        defer { lock.broadcast(); lock.unlock() }
        if !closed { discard(reason) }
    }

    private func discard(_ reason:AssistStream.Change) {
        image = nil
        region = nil
        dirty = false
        digest = nil
        stopped = reason
    }

    func offer(_ status:SCFrameStatus, at time:UInt64, image buffer:CVPixelBuffer?) {
        lock.lock()
        defer { lock.broadcast(); lock.unlock() }
        guard !closed else { return }
        switch status {
        case .complete,.started:
            dirty = true
            guard time >= observed, time != 0 else { image = nil; region = nil; return }
            checkRegion(buffer)
            image = buffer
            observed = time
        case .idle:
            if time > observed { observed = time }
        case .blank: discard(.blank)
        case .suspended: discard(.suspended)
        default: discard(.stopped)
        }
    }

    // An idle stream may not send another display tick until the next
    // interaction. If it already missed two ticks, let the existing
    // same-filter still path run now. This only shortens the wait: next()
    // still requires a fresh timestamp and takes priority over the still.
    func waitBudget(since requested:UInt64,video:Bool,frontmost:Bool) -> TimeInterval {
        let budget = AssistStream.frameWait(video:video,frontmost:frontmost)
        guard !video, budget > 0 else { return budget }
        lock.lock()
        let last = observed
        lock.unlock()
        guard last > 0, requested > last else { return budget }
        let elapsed = CMClockMakeHostTimeFromSystemUnits(requested - last).seconds
        return elapsed >= budget ? 0 : budget
    }

    func next(since time:UInt64,until deadline:Date) throws -> CVPixelBuffer? {
        lock.lock()
        defer { lock.unlock() }
        while !closed && (image == nil || observed < time) {
            if !lock.wait(until:deadline) { break }
        }
        if let stopped { throw stopped }
        return observed >= time ? image : nil
    }

    func stream(_ stream:SCStream,didStopWithError error:Error) {
        invalidate(.streamError)
    }
    func stream(_ stream:SCStream,didOutputSampleBuffer sample:CMSampleBuffer,of type:SCStreamOutputType) {
        guard type == .screen, !IsSecureEventInputEnabled(), sample.isValid,
              let entries = CMSampleBufferGetSampleAttachmentsArray(sample,createIfNecessary:false) as? [[SCStreamFrameInfo:Any]],
              let info = entries.first, let raw = info[.status] as? Int, let status = SCFrameStatus(rawValue:raw) else {
            invalidate(.badSample)
            return
        }
        let timestamp = (info[.displayTime] as? NSNumber)?.uint64Value ?? 0
        offer(status,at:timestamp,image:sample.imageBuffer)
    }
}

// A notification arriving via a window subscription may identify a
// descendant. Only destruction of the bound window invalidates this feed.
// A descendant change still retires the revision used for prefetch.
@available(macOS 14.2,*)
final class WindowObservation {
    let frames:WindowFrames
    let window:AXUIElement
    init(_ window:AXUIElement,_ frames:WindowFrames) {
        self.window = window
        self.frames = frames
    }
    func receive(_ element:AXUIElement,_ event:String) {
        if event == kAXUIElementDestroyedNotification && CFEqual(element,window) {
            frames.invalidate(.destroyed)
        } else { frames.notifyChange() }
    }
}

@available(macOS 14.2,*)
private final class WindowFeed {
    let frames = WindowFrames()
    private let hadAccessibility = AXIsProcessTrusted()
    var invalidation:AssistStream.Change? {
        frames.invalidation ?? (hadAccessibility && !AXIsProcessTrusted() ? .access : nil)
    }
    let config = SCStreamConfiguration()
    private let filter:SCContentFilter
    private let stream:SCStream
    private var watch:DispatchSourceTimer?
    private var encoder:WindowH264?
    private var videoFailure:String?
    private var startup = AssistStream.VideoStartup()

    func prepareVideo() -> Bool {
        if encoder == nil && videoFailure == nil {
            encoder = WindowH264(width:config.width,height:config.height)
            if encoder == nil { videoFailure = "hardware" }
        }
        return encoder != nil
    }

    func encode(_ pixels:Data,into packet:inout Data) -> String? {
        guard prepareVideo() else { return videoFailure ?? "hardware" }
        do {
            packet = try startup.encode({
                guard let encoder else { throw AssistStream.Failure.invalid }
                return try encoder.encode(pixels)
            }, replace:{
                encoder = nil
                return invalidation == nil && prepareVideo()
            })
            return nil
        } catch {
            self.encoder = nil
            if videoFailure == nil { videoFailure = "encoding" }
            return videoFailure
        }
    }

    static func open(pid:pid_t,id:CGWindowID,row:[String:Any],peer:AssistStream.Peer) async throws -> WindowFeed {
        try peer.check()
        let content = try await SCShareableContent.excludingDesktopWindows(true,onScreenWindowsOnly:true)
        try peer.check()
        guard let window = content.windows.first(where: { $0.windowID == id }),
              window.isOnScreen,window.windowLayer == 0,window.owningApplication?.processID == pid,
              let bundle = row["bundle"] as? String, window.owningApplication?.bundleIdentifier == bundle,
              let x = row["x"] as? CGFloat, let y = row["y"] as? CGFloat,
              let width = row["width"] as? CGFloat, let height = row["height"] as? CGFloat,
              window.frame == CGRect(x:x,y:y,width:width,height:height) else { throw AssistStream.Change.owner }
        let feed = try WindowFeed(window)
        try peer.check()
        try await feed.stream.startCapture()
        do { try peer.check() }
        catch { await feed.stop(); throw error }
        feed.monitor(pid:pid,id:id,original:row as NSDictionary)
        if feed.hadAccessibility {
            let bounds = window.frame
            let title = row["title"] as? String
            Thread.detachNewThread { [frames = feed.frames] in
                observeWindow(pid:pid,bounds:bounds,title:title,frames:frames)
            }
        }
        return feed
    }

    private init(_ window:SCWindow) throws {
        filter = SCContentFilter(desktopIndependentWindow:window)
        let scale = min(CGFloat(filter.pointPixelScale),1152 / max(window.frame.width,window.frame.height))
        guard scale > 0, scale.isFinite else { throw AssistStream.Failure.invalid }
        config.width = max(1,Int((window.frame.width * scale).rounded()))
        config.height = max(1,Int((window.frame.height * scale).rounded()))
        config.scalesToFit = true
        config.ignoreShadowsSingleWindow = true
        config.includeChildWindows = false
        config.showsCursor = false
        config.capturesAudio = false
        config.colorSpaceName = CGColorSpace.sRGB
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.minimumFrameInterval = AssistStream.cadence
        config.queueDepth = 3
        stream = SCStream(filter:filter,configuration:config,delegate:frames)
        try stream.addStreamOutput(frames,type:.screen,sampleHandlerQueue:DispatchQueue(label:"com.kteam.screen"))
    }

    // Some controls publish a selection change before the next video frame.
    // Subscribe only when the single AX window matches the bound capture.
    // No child attributes, input text or app-wide subscriptions are needed.
    private static func observeWindow(pid:pid_t,bounds:CGRect,title:String?,frames:WindowFrames) {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app,0.15)
        func attribute(_ element:AXUIElement,_ key:String) -> CFTypeRef? {
            var value:CFTypeRef?
            guard AXUIElementCopyAttributeValue(element,key as CFString,&value) == .success else { return nil }
            return value
        }
        var point = CGPoint.zero, size = CGSize.zero
        guard let windows = attribute(app,kAXWindowsAttribute) as? [AXUIElement], windows.count == 1,
              let window = windows.first, let title, attribute(window,kAXTitleAttribute) as? String == title,
              let position = attribute(window,kAXPositionAttribute), CFGetTypeID(position) == AXValueGetTypeID(),
              let extent = attribute(window,kAXSizeAttribute), CFGetTypeID(extent) == AXValueGetTypeID(),
              AXValueGetValue(position as! AXValue,.cgPoint,&point), AXValueGetValue(extent as! AXValue,.cgSize,&size),
              CGRect(origin:point,size:size) == bounds else { return }
        var observer:AXObserver?
        let observation = WindowObservation(window,frames)
        guard AXObserverCreate(pid,{ _,element,event,context in
            guard let context else { return }
            let target = Unmanaged<WindowObservation>.fromOpaque(context).takeUnretainedValue()
            target.receive(element,event as String)
        },&observer) == .success, let observer else { return }
        let context = Unmanaged.passUnretained(observation).toOpaque()
        let events = [kAXValueChangedNotification,kAXSelectedChildrenChangedNotification,
                      kAXSelectedRowsChangedNotification,kAXLayoutChangedNotification,
                      kAXUIElementDestroyedNotification,kAXTitleChangedNotification]
        var registered = 0
        for name in events {
            guard frames.active else { return }
            if AXObserverAddNotification(observer,window,name as CFString,context) == .success { registered += 1 }
        }
        guard registered > 0 else { return }
        let source = AXObserverGetRunLoopSource(observer)
        CFRunLoopAddSource(CFRunLoopGetCurrent(),source,.defaultMode)
        withExtendedLifetime((observer,observation)) {
            frames.observingWindow(registered == events.count)
            defer {
                frames.observingWindow(false)
                CFRunLoopRemoveSource(CFRunLoopGetCurrent(),source,.defaultMode)
            }
            while frames.active {
                if CFRunLoopRunInMode(.defaultMode,0.5,false) == .finished { break }
            }
        }
    }

    // During an idle voice turn no check may arrive from the desktop.
    // Discard the retained surface and stop at the source on invalidation.
    // The next request will report a change, never rebind to a new target.
    private func monitor(pid:pid_t,id:CGWindowID,original:NSDictionary) {
        let timer = DispatchSource.makeTimerSource(queue:DispatchQueue(label:"com.kteam.screen-check"))
        watch = timer
        timer.schedule(deadline:.now() + .milliseconds(500),repeating:.milliseconds(500),leeway:.milliseconds(40))
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            let reason = self.invalidation ?? {
                switch AssistCapture.checkedTarget(pid:pid,id:id,original:original) {
                case .failure(let reason): return reason
                case .success(let row): return AssistStream.difference(original,row)
                }
            }()
            if let reason {
                self.frames.invalidate(reason)
                self.watch?.cancel()
                self.stream.stopCapture(completionHandler:nil)
                return
            }
        }
        timer.resume()
    }

    func stop() async {
        watch?.cancel()
        frames.offer(.stopped,at:0,image:nil)
        try? await stream.stopCapture()
    }

    func read(since requested:UInt64,wait:TimeInterval,peer:AssistStream.Peer,approval:Bool) async throws -> (bytes:Data,revision:UInt64?) {
        let buffer:CVPixelBuffer
        if !approval, let updated = try frames.next(since:requested,until:Date(timeIntervalSinceNow:wait)) {
            buffer = updated
        } else {
            // A static window need not send callbacks. Take a fresh sample
            // of this exact filter instead of returning an unverified old image.
            try peer.check()
            let still = try await SCScreenshotManager.captureSampleBuffer(contentFilter:filter,configuration:config)
            try peer.check()
            guard still.isValid, let image = still.imageBuffer else { throw AssistStream.Failure.invalid }
            // A stream frame may arrive during a still capture. Prefer that
            // fresh native sample: the two pipelines can rasterize identical
            // content differently, changing every pixel hash on a static view.
            // For an approval and its recheck, use the same still pipeline
            // both times. sampled() must still withhold a racing revision.
            if approval { buffer = image }
            else { buffer = try frames.next(since:requested,until:Date()) ?? image }
        }
        try peer.check()
        let revision = try frames.sampled(buffer,since:requested)
        return (try WindowPixels.copy(buffer,width:config.width,height:config.height),revision)
    }
}

enum WindowPixels {
    static func digest(_ buffer:CVPixelBuffer) -> SHA256.Digest? {
        digest(buffer,in:CGRect(x:0,y:0,width:CVPixelBufferGetWidth(buffer),height:CVPixelBufferGetHeight(buffer)))
    }

    static func digest(_ buffer:CVPixelBuffer,in rect:CGRect) -> SHA256.Digest? {
        let width = CVPixelBufferGetWidth(buffer), height = CVPixelBufferGetHeight(buffer)
        guard (1...1152).contains(width), (1...1152).contains(height),
              !rect.isEmpty, rect == rect.integral, CGRect(x:0,y:0,width:width,height:height).contains(rect),
              CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_32BGRA,
              CVPixelBufferLockBaseAddress(buffer,.readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(buffer,.readOnly) }
        let stride = CVPixelBufferGetBytesPerRow(buffer)
        guard let base = CVPixelBufferGetBaseAddress(buffer), stride >= width*4 else { return nil }
        var hash = SHA256()
        let start = Int(rect.minX)*4, bytes = Int(rect.width)*4
        for y in Int(rect.minY)..<Int(rect.maxY) {
            hash.update(bufferPointer:UnsafeRawBufferPointer(start:base.advanced(by:y*stride+start),count:bytes))
        }
        return hash.finalize()
    }

    static func copy(_ image:CVPixelBuffer,width:Int,height:Int) throws -> Data {
        guard (1...1152).contains(width), (1...1152).contains(height),
              CVPixelBufferGetWidth(image) == width, CVPixelBufferGetHeight(image) == height,
              CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_32BGRA,
              CVPixelBufferLockBaseAddress(image,.readOnly) == kCVReturnSuccess else { throw AssistStream.Failure.invalid }
        defer { CVPixelBufferUnlockBaseAddress(image,.readOnly) }
        let stride = CVPixelBufferGetBytesPerRow(image)
        guard let base = CVPixelBufferGetBaseAddress(image), stride >= width*4 else { throw AssistStream.Failure.invalid }
        var packed = Data(count:width*height*4)
        // Ignore IOSurface stride padding. Flatten premultiplied BGRA on
        // white so invisible pixels can never reach OCR or the encoder.
        packed.withUnsafeMutableBytes { (dst:UnsafeMutableRawBufferPointer) in
            for y in 0..<height {
                let row = base.advanced(by:y*stride).assumingMemoryBound(to:UInt8.self)
                for x in 0..<width {
                    let i = x*4, j = (y*width+x)*4
                    let white = 255-Int(row[i+3])
                    dst[j] = UInt8(clamping:Int(row[i])+white)
                    dst[j+1] = UInt8(clamping:Int(row[i+1])+white)
                    dst[j+2] = UInt8(clamping:Int(row[i+2])+white)
                    dst[j+3] = 255
                }
            }
        }
        return packed
    }
}

// The wire format is exactly one Annex B access unit with standalone
// parameter sets and IDR slices. A discarded view can never be referenced
// by a later approved view, even across pauses or changes of model.
private let videoLimit = 4 * 1024 * 1024
private let startCode = Data([0,0,0,1])

private func hardware(_ session:VTSession, _ key:CFString) -> Bool {
    var property:Unmanaged<CFTypeRef>?
    guard VTSessionCopyProperty(session,key:key,allocator:nil,valueOut:&property) == noErr else { return false }
    return (property?.takeRetainedValue() as? Bool) == true
}

private final class VideoResult<T>:@unchecked Sendable {
    var value:T?
}

final class WindowH264 {
    private let session:VTCompressionSession
    private let sourceWidth:Int, sourceHeight:Int
    let width:Int, height:Int

    init?(width:Int,height:Int) {
        guard (1...1152).contains(width),(1...1152).contains(height) else { return nil }
        sourceWidth = width
        sourceHeight = height
        self.width = width + width%2
        self.height = height + height%2
        let spec = [kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder:true] as CFDictionary
        let attributes = [kCVPixelBufferPixelFormatTypeKey:kCVPixelFormatType_32BGRA,
                          kCVPixelBufferIOSurfacePropertiesKey:[:] as [String:Any]] as CFDictionary
        var created:VTCompressionSession?
        guard VTCompressionSessionCreate(allocator:nil,width:Int32(self.width),height:Int32(self.height),
            codecType:kCMVideoCodecType_H264,encoderSpecification:spec,imageBufferAttributes:attributes,
            compressedDataAllocator:nil,outputCallback:nil,refcon:nil,compressionSessionOut:&created) == noErr,
            let created else { return nil }
        self.session = created
        let properties = [kVTCompressionPropertyKey_RealTime:true,
                          kVTCompressionPropertyKey_AllowFrameReordering:false,
                          kVTCompressionPropertyKey_MaxKeyFrameInterval:1,
                          kVTCompressionPropertyKey_ProfileLevel:kVTProfileLevel_H264_Baseline_AutoLevel] as CFDictionary
        guard VTSessionSetProperties(created,propertyDictionary:properties) == noErr,
              VTCompressionSessionPrepareToEncodeFrames(created) == noErr,
              hardware(created,kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder) else { return nil }
    }

    deinit { VTCompressionSessionInvalidate(session) }

    func encode(_ pixels:Data) throws -> Data {
        // Use only the packed opaque bytes already delivered to local OCR.
        // Pad an odd right or bottom edge in the video copy, never the PNG.
        var input:CVPixelBuffer?
        guard pixels.count == sourceWidth*sourceHeight*4,
              let pool = VTCompressionSessionGetPixelBufferPool(session),
              CVPixelBufferPoolCreatePixelBuffer(nil,pool,&input) == kCVReturnSuccess,
              let input, CVPixelBufferGetWidth(input) == width, CVPixelBufferGetHeight(input) == height,
              CVPixelBufferGetPixelFormatType(input) == kCVPixelFormatType_32BGRA,
              CVPixelBufferLockBaseAddress(input,[]) == kCVReturnSuccess else { throw AssistStream.Failure.invalid }
        let stride = CVPixelBufferGetBytesPerRow(input)
        guard let base = CVPixelBufferGetBaseAddress(input), stride >= width*4 else {
            CVPixelBufferUnlockBaseAddress(input,[])
            throw AssistStream.Failure.invalid
        }
        pixels.withUnsafeBytes { source in
            for y in 0..<sourceHeight {
                let row = base.advanced(by:y*stride)
                memcpy(row,source.baseAddress!.advanced(by:y*sourceWidth*4),sourceWidth*4)
                memset(row.advanced(by:sourceWidth*4),255,stride-sourceWidth*4)
            }
            if height > sourceHeight { memset(base.advanced(by:sourceHeight*stride),255,stride) }
        }
        CVPixelBufferUnlockBaseAddress(input,[])
        defer {
            if CVPixelBufferLockBaseAddress(input,[]) == kCVReturnSuccess {
                if let bytes = CVPixelBufferGetBaseAddress(input) { memset(bytes,0,height*stride) }
                CVPixelBufferUnlockBaseAddress(input,[])
            }
        }
        let output = VideoResult<CMSampleBuffer>()
        let stamp = CMClockGetTime(CMClockGetHostTimeClock())
        let status = VTCompressionSessionEncodeFrame(session,imageBuffer:input,presentationTimeStamp:stamp,
            duration:.invalid,frameProperties:[kVTEncodeFrameOptionKey_ForceKeyFrame:true] as CFDictionary,
            infoFlagsOut:nil) { code,flags,sample in
                if code == noErr && !flags.contains(.frameDropped) { output.value = sample }
            }
        guard status == noErr,VTCompressionSessionCompleteFrames(session,untilPresentationTimeStamp:.invalid) == noErr,
              let sample = output.value,sample.isValid,sample.numSamples == 1,
              let description = sample.formatDescription,let block = sample.dataBuffer else {
            VTCompressionSessionInvalidate(session)
            throw AssistStream.Failure.invalid
        }
        var packet = Data()
        for index in 0..<2 {
            var pointer:UnsafePointer<UInt8>?
            var size = 0, count = 0, header:Int32 = 0
            guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(description,parameterSetIndex:index,
              parameterSetPointerOut:&pointer,parameterSetSizeOut:&size,parameterSetCountOut:&count,
              nalUnitHeaderLengthOut:&header) == noErr, let pointer,count == 2,header == 4,
              (2...4096).contains(size),pointer[0]&31 == (index == 0 ? 7 : 8) else { throw AssistStream.Failure.invalid }
            packet.append(startCode)
            packet.append(pointer,count:size)
        }
        let length = CMBlockBufferGetDataLength(block)
        guard length > 4,length <= videoLimit-packet.count else { throw AssistStream.Failure.invalid }
        var avcc = Data(count:length)
        defer { avcc.resetBytes(in:avcc.indices) }
        guard avcc.withUnsafeMutableBytes({ bytes in
            CMBlockBufferCopyDataBytes(block,atOffset:0,dataLength:length,destination:bytes.baseAddress!)
        }) == noErr else { throw AssistStream.Failure.invalid }
        var offset = 0, slices = 0
        while offset < length {
            guard length-offset >= 5 else { throw AssistStream.Failure.invalid }
            let size = avcc[offset..<offset+4].reduce(0) { $0*256 + Int($1) }
            offset += 4
            guard size >= 1,size <= length-offset else { throw AssistStream.Failure.invalid }
            switch avcc[offset]&31 {
            case 5:
                slices += 1
                guard slices <= 62 else { throw AssistStream.Failure.invalid }
                packet.append(startCode)
                packet.append(avcc[offset..<offset+size])
            case 6,9: break // Exclude SEI and access unit delimiters.
            default: throw AssistStream.Failure.invalid
            }
            offset += size
        }
        guard slices > 0 else { throw AssistStream.Failure.invalid }
        return packet
    }
}

final class WindowVideoDecoder {
    private var session:VTDecompressionSession?
    private var format:CMVideoFormatDescription?

    deinit { if let session { VTDecompressionSessionInvalidate(session) } }

    // Reuse a hardware session only with the exact same parameter sets.
    private func decoder(_ description:CMVideoFormatDescription) throws -> VTDecompressionSession {
        if let session,let format,CMFormatDescriptionEqual(format,otherFormatDescription:description) { return session }
        if let session { VTDecompressionSessionInvalidate(session) }
        session = nil
        let spec = [kVTVideoDecoderSpecification_RequireHardwareAcceleratedVideoDecoder:true] as CFDictionary
        let output = [kCVPixelBufferPixelFormatTypeKey:kCVPixelFormatType_32BGRA] as CFDictionary
        var created:VTDecompressionSession?
        guard VTDecompressionSessionCreate(allocator:nil,formatDescription:description,decoderSpecification:spec,
            imageBufferAttributes:output,outputCallback:nil,decompressionSessionOut:&created) == noErr,let created,
            hardware(created,kVTDecompressionPropertyKey_UsingHardwareAcceleratedVideoDecoder) else {
            throw AssistStream.Failure.invalid
        }
        format = description
        session = created
        return created
    }

    func decode(_ packet:Data) throws -> Data {
        guard (18...videoLimit).contains(packet.count),packet.starts(with:startCode) else { throw AssistStream.Failure.invalid }
        var ranges:[Range<Int>] = [], offset = 0
        while offset < packet.count {
            guard ranges.count < 64 else { throw AssistStream.Failure.invalid }
            let start = offset+4
            guard start+2 <= packet.count else { throw AssistStream.Failure.invalid }
            let end = packet.range(of:startCode,in:start..<packet.count)?.lowerBound ?? packet.count
            let type:UInt8 = ranges.isEmpty ? 7 : ranges.count == 1 ? 8 : 5
            guard packet[start]&0x80 == 0,packet[start]&0x60 != 0,packet[start]&31 == type,end-start >= 2,
                  (type == 5 || end-start <= 4096) else { throw AssistStream.Failure.invalid }
            ranges.append(start..<end)
            offset = end
        }
        guard ranges.count >= 3 else { throw AssistStream.Failure.invalid }
        var description:CMVideoFormatDescription?
        let status = packet.withUnsafeBytes { raw -> OSStatus in
            let first = raw.bindMemory(to:UInt8.self).baseAddress!
            let sets = ranges.prefix(2).map{ first.advanced(by:$0.lowerBound) }
            return CMVideoFormatDescriptionCreateFromH264ParameterSets(allocator:nil,parameterSetCount:2,
                parameterSetPointers:sets,parameterSetSizes:ranges.prefix(2).map(\.count),nalUnitHeaderLength:4,
                formatDescriptionOut:&description)
        }
        guard status == noErr,let description else { throw AssistStream.Failure.invalid }
        let size = CMVideoFormatDescriptionGetDimensions(description)
        guard (2...1152).contains(size.width),(2...1152).contains(size.height),
              size.width%2 == 0,size.height%2 == 0 else { throw AssistStream.Failure.invalid }
        var coded = Data()
        defer { coded.resetBytes(in:coded.indices) }
        for range in ranges.dropFirst(2) {
            var n = UInt32(range.count).bigEndian
            withUnsafeBytes(of:&n) { coded.append(contentsOf:$0) }
            coded.append(packet[range])
        }
        var memory:CMBlockBuffer?
        guard CMBlockBufferCreateWithMemoryBlock(allocator:nil,memoryBlock:nil,blockLength:coded.count,
            blockAllocator:nil,customBlockSource:nil,offsetToData:0,dataLength:coded.count,flags:0,
            blockBufferOut:&memory) == noErr,let memory,
            coded.withUnsafeBytes({ raw in CMBlockBufferReplaceDataBytes(with:raw.baseAddress!,
             blockBuffer:memory,offsetIntoDestination:0,dataLength:raw.count) }) == noErr else { throw AssistStream.Failure.invalid }
        var sample:CMSampleBuffer?
        let timing = CMSampleTimingInfo(duration:.invalid,presentationTimeStamp:CMClockGetTime(CMClockGetHostTimeClock()),
                                        decodeTimeStamp:.invalid)
        guard CMSampleBufferCreateReady(allocator:nil,dataBuffer:memory,formatDescription:description,sampleCount:1,
            sampleTimingEntryCount:1,sampleTimingArray:[timing],sampleSizeEntryCount:1,sampleSizeArray:[coded.count],
            sampleBufferOut:&sample) == noErr,let sample else { throw AssistStream.Failure.invalid }
        let active = try decoder(description)
        let output = VideoResult<CVPixelBuffer>()
        let decoded = VTDecompressionSessionDecodeFrame(active,sampleBuffer:sample,flags:[],infoFlagsOut:nil) {
            code,flags,buffer,_,_ in
            if code == noErr && !flags.contains(.frameDropped) { output.value = buffer }
        }
        guard decoded == noErr,let buffer = output.value,
              CVPixelBufferGetWidth(buffer) == Int(size.width),CVPixelBufferGetHeight(buffer) == Int(size.height) else {
            throw AssistStream.Failure.invalid
        }
        var image:CGImage?
        guard VTCreateCGImageFromCVPixelBuffer(buffer,options:nil,imageOut:&image) == noErr,let image,
              let jpeg = CFDataCreateMutable(nil,0),
              let dest = CGImageDestinationCreateWithData(jpeg,"public.jpeg" as CFString,1,nil) else {
            throw AssistStream.Failure.invalid
        }
        CGImageDestinationAddImage(dest,image,[kCGImageDestinationLossyCompressionQuality:0.84] as CFDictionary)
        guard CGImageDestinationFinalize(dest),CFDataGetLength(jpeg) <= videoLimit else { throw AssistStream.Failure.invalid }
        return jpeg as Data
    }

    static func run() -> Never {
        let decoder = WindowVideoDecoder()
        do {
            while true {
                let header = FileHandle.standardInput.readData(ofLength:4)
                if header.isEmpty { exit(0) }
                guard header.count == 4 else { exit(1) }
                let n = header.reduce(0) { $0*256 + Int($1) }
                guard (18...videoLimit).contains(n) else { exit(1) }
                try autoreleasepool {
                    var packet = FileHandle.standardInput.readData(ofLength:n)
                    defer { packet.resetBytes(in:packet.indices) }
                    guard packet.count == n else { throw AssistStream.Failure.invalid }
                    var jpeg = try decoder.decode(packet)
                    defer { jpeg.resetBytes(in:jpeg.indices) }
                    var length = UInt32(jpeg.count).bigEndian
                    try withUnsafeBytes(of:&length) { try FileHandle.standardOutput.write(contentsOf:Data($0)) }
                    try FileHandle.standardOutput.write(contentsOf:jpeg)
                }
            }
        } catch { exit(1) }
    }
}
