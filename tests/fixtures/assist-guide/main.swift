import AppKit

func parse(_ row:[String:Any]) -> GuideCommand? {
    GuideCommand.parse(try! JSONSerialization.data(withJSONObject:row))
}

let binding:[String:Any] = ["kind":"bind","stamp":"signed","bundle":"org.test","x":-100,"y":200,"width":1000,"height":800]
guard case let .bind(bound) = parse(binding) else { fatalError() }
precondition(bound.stamp == "signed" && bound.bundle == "org.test" && bound.frame.minX == -100)
guard case let .bind(front) = parse(binding.merging(["frontTitle":"题目"]){ _,new in new }) else { fatalError() }
precondition(front.frontTitle == "题目")
precondition(parse(binding.merging(["frontTitle":false]){ _,new in new }) == nil)
for bad in [["width":0],["x":"-100"],["height":true],["stamp":""],["app":"other"]] as [[String:Any]] {
    precondition(parse(binding.merging(bad){ _,new in new }) == nil)
}

let point:[String:Any] = ["kind":"point","x":0.1,"y":0.2,"w":0.1,"h":0.1,"text":""]
guard case let .show(pointer) = parse(point) else { fatalError() }
precondition(pointer.pointer && pointer.text.isEmpty)
guard case let .show(answer) = parse(["kind":"answer","text":"查找\n 对应标签"]) else { fatalError() }
precondition(!answer.pointer && answer.target == nil && answer.text == "查找 对应标签")
guard case .hide = parse(["kind":"hide"]) else { fatalError() }
for bad in [["x":-0.001],["y":true],["w":0],["h":0.9],["extra":"foo"],["kind":"click"],
            ["text":String(repeating:"😀",count:81)],["text":"a\u{202e}b"]] as [[String:Any]] {
    precondition(parse(point.merging(bad){ _,new in new }) == nil)
}
precondition(parse(["kind":"point","text":"X"]) == nil)
precondition(parse(["kind":"answer","text":"  "]) == nil)
precondition(parse(["kind":"hide","text":"X"]) == nil)
precondition(parse(["kind":"answer","text":"X","y":0]) == nil)
precondition(GuideCommand.parse(Data(count:4097)) == nil)

let primary = CGRect(x:0,y:0,width:1500,height:1100)
let secondary = CGRect(x:-1000,y:-300,width:1000,height:1100)
let window = GuideLayout.flipped(CGRect(x:-940,y:360,width:800,height:600),height:1100)
precondition(window == CGRect(x:-940,y:140,width:800,height:600))
let mark = GuideLayout.anchor(pointer,window:window)!
precondition(mark.x == -820 && mark.y == 590)
precondition(GuideLayout.visible(window,anchor:mark,screens:[primary,secondary]) == window)
precondition(GuideLayout.visible(window,anchor:mark,screens:[primary]) == nil)
let across = CGRect(x:-240,y:100,width:800,height:600)
precondition(GuideLayout.visible(across,anchor:nil,screens:[primary,secondary]) == across.intersection(primary))
precondition(GuideLayout.visible(across,anchor:CGPoint(x:-20,y:300),screens:[primary,secondary]) == across.intersection(secondary))
let size = CGSize(width:440,height:90)
let dock = GuideLayout(anchor:nil,pointer:false,size:size,visible:window)!
precondition(window.contains(dock.frame) && dock.bubble!.midY > window.midY)
for x in [window.minX+1,window.midX,window.maxX-1] {
    for y in [window.minY+1,window.midY,window.maxY-1] {
        let target = CGPoint(x:x,y:y)
        for point in [true,false] {
            let guide = GuideLayout(anchor:target,pointer:point,size:size,visible:window)!
            precondition(guide.frame.contains(target) && window.contains(guide.frame))
            precondition(!guide.bubble!.contains(target) && guide.frame.contains(guide.bubble!))
            for progress:CGFloat in [0,0.5,1] {
                let path = guide.pointerPath(progress:progress)
                if !point { precondition(path == nil); continue }
                let bounds = path!.boundingBoxOfPath
                let tip = path!.currentPoint
                precondition(tip.x == bounds.minX && tip.y == bounds.maxY)
                precondition(guide.frame.contains(bounds) && !guide.bubble!.intersects(bounds))
                if progress == 1 { precondition(tip == target) }
            }
        }
    }
}

let arrow = GuideLayout(anchor:CGPoint(x:window.midX,y:window.midY),pointer:true,size:.zero,visible:window)!
precondition(arrow.bubble == nil && window.contains(arrow.frame))
precondition(arrow.pointerPath(progress:0)!.currentPoint != arrow.anchor)
let send = GuideCommand.Mark(text:"",target:CGRect(x:0.92,y:0.95,width:0.06,height:0.035),pointer:true)
let tip = GuideLayout.anchor(send,window:window)!
let button = CGRect(x:window.minX+window.width*0.92,y:window.maxY-window.height*0.985,
                    width:window.width*0.06,height:window.height*0.035)
let edge = GuideLayout(anchor:tip,pointer:true,size:.zero,visible:window)!
let landed = edge.pointerPath(progress:1)!
precondition(button.contains(landed.currentPoint) && edge.bubble == nil)
precondition(landed.boundingBoxOfPath.maxY == tip.y && landed.boundingBoxOfPath.minX == tip.x)
precondition(edge.pointerPath(progress:0)!.currentPoint != tip && edge.frame.contains(landed.boundingBoxOfPath))
let coverage = CGRect(x:80,y:230,width:100,height:120)
func row(_ pid:pid_t,_ id:CGWindowID,_ frame:CGRect,_ layer:Int = 0) -> [String:Any] {
    [kCGWindowOwnerPID as String:pid,kCGWindowNumber as String:id,kCGWindowLayer as String:layer,
     kCGWindowBounds as String:frame.dictionaryRepresentation,kCGWindowSharingState as String:1,
     kCGWindowAlpha as String:1.0,kCGWindowName as String:"Title"]
}
let target = row(50,1,bound.frame)
func clear(_ list:[[String:Any]]) -> Bool {
    GuideVisibility.clear(list,pid:50,id:1,original:bound.frame,title:"Title",coverage:coverage,helper:88,isCursor:{ $0 == 76 && $1 == primary },isDock:{ $0 == 99 })
}
let outside = CGRect(x:700,y:800,width:150,height:150)
precondition(clear([target]) && !clear([]))
precondition(clear([row(88,2,coverage,3),row(51,3,outside,3),target]))
precondition(!clear([row(51,2,coverage,3),target]))
precondition(!clear([row(50,2,outside),target]))
precondition(clear([row(50,2,CGRect(x:6,y:39,width:66,height:20)),target]))
precondition(!clear([row(50,2,CGRect(x:82,y:236,width:66,height:20)),target]))
precondition(!clear([row(50,1,bound.frame.offsetBy(dx:1,dy:0))]))
precondition(!clear([row(52,1,bound.frame)]))
precondition(!clear([target.merging([kCGWindowName as String:"Changed"]){ _,v in v }]))
let dockLevel = Int(CGWindowLevelForKey(.dockWindow))
func backing(_ pid:pid_t,_ level:Int) -> [String:Any] {
    row(pid,2,primary,level).merging([kCGWindowName as String:"Dock"]){ _,v in v }
}
precondition(clear([backing(99,dockLevel),target]))
precondition(!clear([backing(98,dockLevel),target]))
precondition(!clear([backing(99,0),target]))
precondition(!clear([row(99,2,primary,dockLevel),target]))
func cursor(_ pid:pid_t,_ rect:CGRect) -> [String:Any] {
    row(pid,2,rect).merging([kCGWindowName as String:""]){ _,v in v }
}
precondition(clear([cursor(76,primary),target]))
precondition(!clear([cursor(76,coverage),target]))
precondition(!clear([cursor(75,primary),target]))
precondition(!clear([row(76,2,primary),target]))
print("passed")
