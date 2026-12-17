import CoreGraphics
import Foundation

if CommandLine.arguments.dropFirst() == ["--voice-option"] {
    VoiceOption.run()
}

var detector = VoiceOption()
var time:TimeInterval = 1
var count:UInt32 = 0
var activity:UInt32 = 0
func tick(_ flags:CGEventFlags, delta:UInt32 = 1, blocked:Bool = false, idle:TimeInterval = 10, gap:TimeInterval = 0.03, opens:Bool = false) {
    time += gap
    count &+= delta
    let result = detector.sample(at:time,changes:count,flags:flags,blocked:blocked,activity:activity,idle:idle)
    precondition(result == opens, "unexpected transition at \(time)")
}

let option = CGEventFlags.maskAlternate
let left = CGEventFlags(rawValue:option.rawValue | 0x20)
let right = CGEventFlags(rawValue:option.rawValue | 0x40)
tick(left) // already held at launch
tick([])
for key in [left,right,option] {
    tick(key)
    tick(key,delta:0)
    tick([],opens:true)
    tick(key) // repeat within cooldown
    tick([])
    tick([],delta:0,gap:0.5)
}
for other:CGEventFlags in [.maskCommand,.maskControl,.maskShift,.maskSecondaryFn] {
    tick(other)
    tick([other,option])
    tick(option)
    tick([])
    tick(option)
    tick([other,option])
    tick(other)
    tick([])
}
tick(left)
tick(left.union(right))
tick(right)
tick([])
tick(option,delta:3) // multiple transitions between samples
tick([])
tick(option)
tick([],delta:3)
tick(option)
activity &+= 1 // a complete key, click, scroll or drag during the hold
tick([])
tick(option)
tick([],idle:0.01) // key repeat without a counter change
tick(option,idle:0.01) // chord inside the first sample
tick([])
tick(option,blocked:true) // secure field or mouse already held
tick([])
tick(option)
tick(option,delta:0,blocked:true)
tick([])
tick(option)
tick([],blocked:true)
tick(option)
for _ in 0..<60 { tick(option,delta:0) }
tick([])
tick(option)
tick([],gap:0.25) // stalled poll
tick(option)
tick([],opens:true)
// Modifier flags and counts can be delivered in different samples, or the
// session counter can advance twice for one physical transition.
for advance:UInt32 in [0,1,2] {
    tick([],delta:0,gap:0.5)
    tick(right,delta:advance,gap:0.01)
    tick([],delta:advance,gap:0.02,opens:true)
}
tick([],delta:0,gap:0.5)
tick(left,delta:0)
tick(left,delta:1)
for _ in 0..<16 { tick(left,delta:0) }
tick([],delta:0,opens:true)
tick([],delta:1)
tick([],delta:0,gap:0.5)
tick(left.union(right))
tick([])
tick(option)
tick(option,delta:2) // unseen press and release of another modifier
tick([])
tick(option,delta:0)
activity &+= 2
tick([],delta:0)
tick(option)
tick([],opens:true)
// Replay real short and deliberate taps on both sides, including the hold
// that the old detector dropped despite an otherwise clean release.
for side in [left,right] {
    for duration in [0.106,1.438] {
        tick([],delta:0,gap:0.5)
        tick(side,gap:0.015)
        let down = time
        while time-down+0.015 < duration { tick(side,delta:0,gap:0.015) }
        tick([],gap:duration-(time-down),opens:true)
    }
}
print("passed")
