import Carbon.HIToolbox
import CoreGraphics
import Foundation

// The idle path reads one aggregate counter. No event tap, keystroke or
// application content enters the helper or crosses the pipe.
struct VoiceOption {
    private static let modifiers:CGEventFlags = [.maskAlternate,.maskCommand,.maskControl,.maskShift,.maskSecondaryFn]
    private static let conflicts:[CGEventType] = [
        .keyDown,.keyUp,.leftMouseDown,.leftMouseUp,.rightMouseDown,.rightMouseUp,
        .otherMouseDown,.otherMouseUp,.leftMouseDragged,.rightMouseDragged,.otherMouseDragged,.scrollWheel
    ]
    private var changes:UInt32?
    private var lastSample:TimeInterval = 0
    private var neutral = false
    private var pressed:TimeInterval?
    private var cooldown:TimeInterval = 0

    // Called on every timer tick. A missed modifier transition, pause or
    // already-held Option invalidates the gesture until all modifiers clear.
    mutating func sample(at now:TimeInterval, changes count:UInt32,
                         flags:@autoclosure () -> CGEventFlags,
                         blocked:@autoclosure () -> Bool,
                         idle:@autoclosure () -> TimeInterval) -> Bool {
        let previous = changes
        let before = lastSample
        changes = count
        lastSample = now
        let continuous = now >= before && now - before < 0.12
        if previous == count {
            if let start = pressed, !continuous || now - start > 0.35 || blocked() {
                pressed = nil
            }
            return false
        }

        let current = flags().intersection(Self.modifiers)
        let wasNeutral = neutral
        neutral = current.isEmpty
        let start = pressed
        pressed = nil
        guard let previous, count &- previous == 1, continuous, now >= cooldown, !blocked() else { return false }
        if wasNeutral && current == .maskAlternate {
            // Use the preceding neutral sample as a conservative lower bound
            // so even Option+Space fully inside a single tick cancels the tap.
            pressed = before
            return false
        }
        guard neutral, let start, now - start <= 0.35, idle() > now - start else { return false }
        cooldown = now + 0.35
        return true
    }

    private mutating func poll() -> Bool {
        let source = CGEventSourceStateID.hidSystemState
        return sample(at:ProcessInfo.processInfo.systemUptime,
            changes:CGEventSource.counterForEventType(source,eventType:.flagsChanged),
            flags:CGEventSource.flagsState(source),
            blocked:IsSecureEventInputEnabled() ||
                CGEventSource.buttonState(source,button:.left) ||
                CGEventSource.buttonState(source,button:.right) ||
                CGEventSource.buttonState(source,button:.center),
            idle:Self.conflicts.map { CGEventSource.secondsSinceLastEventType(source,eventType:$0) }.min() ?? 0)
    }

    static func run() -> Never {
        var gesture = VoiceOption()
        _ = gesture.poll()
        let timer = DispatchSource.makeTimerSource(queue:DispatchQueue(label:"com.kteam.voice-option"))
        timer.schedule(deadline:.now() + .milliseconds(30), repeating:.milliseconds(30), leeway:.milliseconds(5))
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
