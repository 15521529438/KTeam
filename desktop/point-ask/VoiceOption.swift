import Carbon.HIToolbox
import CoreGraphics
import Foundation
import IOKit.hidsystem

// Only modifier state is observed. Ordinary keys, clicks and scrolling are
// aggregate activity counters, never key codes, event contents or text.
struct VoiceOption {
    private static let sides = CGEventFlags(rawValue:UInt64(NX_DEVICELALTKEYMASK | NX_DEVICERALTKEYMASK))
    private static let modifiers:CGEventFlags = [.maskAlternate,.maskCommand,.maskControl,.maskShift,.maskSecondaryFn]
    private static let conflicts:[CGEventType] = [
        .keyDown,.keyUp,.leftMouseDown,.leftMouseUp,.rightMouseDown,.rightMouseUp,
        .otherMouseDown,.otherMouseUp,.leftMouseDragged,.rightMouseDragged,.otherMouseDragged,.scrollWheel
    ]
    private static let source = CGEventSourceStateID.combinedSessionState
    private static let maxHold:TimeInterval = 1.6
    private var changes:UInt32?
    private var lastSample:TimeInterval = 0
    private var previous:CGEventFlags?
    private var pressed:(time:TimeInterval,activity:UInt32)?
    private var cooldown:TimeInterval = 0

    // A physical transition and the global modifier counter need not be
    // visible in the same tick. The observed flags determine the edges.
    mutating func sample(at now:TimeInterval, changes count:UInt32,
                         flags:CGEventFlags,
                         blocked:@autoclosure () -> Bool,
                         activity:@autoclosure () -> UInt32,
                         idle:@autoclosure () -> TimeInterval) -> Bool {
        let before = lastSample
        let delta = count &- (changes ?? count)
        let prior = previous
        let current = flags.intersection(Self.modifiers.union(Self.sides))
        previous = current
        changes = count
        lastSample = now
        guard let prior, now >= before, now-before < 0.12, delta <= 2 else {
            pressed = nil
            return false
        }
        if prior == current {
            if let start = pressed, delta == 2 || now-start.time > Self.maxHold || blocked() {
                pressed = nil
            }
            return false
        }
        let start = pressed
        pressed = nil
        guard now >= cooldown, !blocked() else { return false }
        if prior.isEmpty && current.subtracting(Self.sides) == .maskAlternate && !current.contains(Self.sides) {
            // A chord can begin inside the tick before the down edge. Check
            // that interval once, then compare activity across the hold.
            let baseline = activity()
            if idle() > now-before { pressed = (now,baseline) }
            return false
        }
        // Auto-repeated keystrokes can update the idle time without advancing the counter.
        guard current.isEmpty, let start, now-start.time <= Self.maxHold,
              activity() == start.activity, idle() > now-start.time else { return false }
        cooldown = now + 0.35
        return true
    }

    private static func activity() -> UInt32 {
        conflicts.reduce(0) { $0 &+ CGEventSource.counterForEventType(source,eventType:$1) }
    }

    private mutating func poll() -> Bool {
        let source = Self.source
        let flags = CGEventSource.flagsState(source).union(CGEventSource.flagsState(.hidSystemState))
        return sample(at:ProcessInfo.processInfo.systemUptime,
            changes:CGEventSource.counterForEventType(source,eventType:.flagsChanged),
            flags:flags,
            blocked:IsSecureEventInputEnabled() ||
                CGEventSource.buttonState(source,button:.left) ||
                CGEventSource.buttonState(source,button:.right) ||
                CGEventSource.buttonState(source,button:.center),
            activity:Self.activity(),
            idle:Self.conflicts.map { CGEventSource.secondsSinceLastEventType(source,eventType:$0) }.min() ?? 0)
    }

    static func run() -> Never {
        var gesture = VoiceOption()
        _ = gesture.poll()
        let timer = DispatchSource.makeTimerSource(queue:DispatchQueue(label:"com.kteam.voice-option"))
        timer.schedule(deadline:.now() + .milliseconds(15), repeating:.milliseconds(15), leeway:.milliseconds(1))
        timer.setEventHandler {
            if gesture.poll() {
                print("open")
                fflush(stdout)
            }
        }
        print("ready")
        fflush(stdout)
        timer.resume()
        // The desktop's pipe is the lifetime of this watcher.
        var byte:UInt8 = 0
        while read(STDIN_FILENO,&byte,1) > 0 {}
        timer.cancel()
        exit(0)
    }
}
