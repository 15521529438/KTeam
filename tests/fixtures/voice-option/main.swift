import CoreGraphics
import Foundation

if CommandLine.arguments.dropFirst() == ["--voice-option"] {
    VoiceOption.run()
}

var detector = VoiceOption()
var time:TimeInterval = 1
var count:UInt32 = 0
func tick(_ flags:CGEventFlags, delta:UInt32 = 1, blocked:Bool = false, idle:TimeInterval = 10, gap:TimeInterval = 0.03, opens:Bool = false) {
    time += gap
    count &+= delta
    let result = detector.sample(at:time,changes:count,flags:flags,blocked:blocked,idle:idle)
    precondition(result == opens)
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
tick([],idle:0.01) // key, click, scroll or drag during press
tick(option,blocked:true) // secure field or mouse already held
tick([])
tick(option)
tick(option,delta:0,blocked:true)
tick([])
tick(option)
tick([],blocked:true)
tick(option)
for _ in 0..<13 { tick(option,delta:0) }
tick([])
tick(option)
tick([],gap:0.25) // stalled poll
tick(option)
tick([],opens:true)
print("passed")
