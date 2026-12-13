import AppKit
import SwiftUI

// Exercise the native composer without a window, microphone or desktop access.
_ = NSApplication.shared.setActivationPolicy(.prohibited)
var outgoing = [[String:Any]]()
func emit(_ event:[String:Any]) { outgoing.append(event) }

func input(_ draft: String, expanded: Bool = false, direct: Bool = false) -> InputLayout {
    InputLayout(draft:draft, expanded:expanded, direct:direct, details:false, available:1000)
}

let small = input("")
precondition(!small.stacked && small.width < input("",direct:true).width)
let multi = input("有哪些风险，需要提前向哪些人确认？")
precondition(multi.stacked && multi.width > small.width)
precondition(input("短\n句").stacked)
precondition(input(String(repeating:"长问题",count:1024)).editorHeight <= 104)
precondition(input("",expanded:true).width > multi.width)
let chatSize = CGSize(width:InputLayout.conversationWidth,height:234)
let compactSize = CGSize(width:small.width,height:44)
for screen in [CGRect(x:10,y:10,width:1360,height:800),CGRect(x:-990,y:-400,width:960,height:650)] {
    for x in [screen.minX, screen.midX, screen.maxX-125] {
        for y in [screen.minY,screen.midY,screen.maxY-36] {
            let area = CGRect(x:x,y:y,width:125,height:36)
            let anchor = PanelAnchor(area:area,in:screen,size:compactSize)
            let bar = anchor.frame(for:compactSize,in:screen)
            let chat = anchor.frame(for:chatSize,in:screen)
            precondition(screen.contains(bar) && screen.contains(chat))
            precondition(!bar.intersects(area) && !chat.intersects(area))
            precondition(anchor.above ? bar.minY == chat.minY : bar.maxY == chat.maxY)
            precondition(bar.minX == chat.minX || bar.maxX == chat.maxX)
        }
    }
}
let screen = CGRect(x:0,y:0,width:1440,height:880)
let dock = PanelAnchor(dockedIn:screen)
let row = CGSize(width:404,height:44)
let initialBar = dock.frame(for:row,in:screen)
precondition(initialBar.midX == screen.midX && initialBar.minY == dock.frame(for:chatSize,in:screen).minY)
let cards = (0..<3).map { CGRect(x:210+$0*350,y:200,width:320,height:410) }
for count in 1...3 {
    let kept = dock.keepingClear(of:Array(cards.prefix(count)),size:row,in:screen)
    precondition(kept.frame(for:row,in:screen) == initialBar)
}
let blocking = CGRect(x:630,y:25,width:240,height:102)
let shifted = dock.keepingClear(of:cards+[blocking],size:row,in:screen).frame(for:row,in:screen)
precondition(screen.contains(shifted) && !shifted.intersects(blocking))
let launch = CGPoint(x:247,y:464), landing = CGPoint(x:608,y:70)
let popped = PointFlight.sample(from:launch,to:landing,elapsed:0.13)
let middle = PointFlight.sample(from:launch,to:landing,elapsed:0.33)
let landed = PointFlight.sample(from:launch,to:landing,elapsed:0.53)
precondition(popped.center.y > launch.y && popped.side > middle.side && middle.side > landed.side)
precondition(middle.center.y > (popped.center.y+landing.y)/2 && landed.center == landing && landed.side == 24)
let dragged = PanelAnchor(moved:CGRect(x:148,y:600,width:250,height:44))
let after = dragged.frame(for:chatSize,in:screen)
precondition(after.minX == 148 && after.maxY == 644)

let nearEdge = CGRect(x:340,y:261,width:120,height:32)
let initial = PanelAnchor(area:nearEdge,in:screen,size:compactSize)
let tall = CGSize(width:458,height:385)
let flippedAnchor = initial.adjusted(for:tall,in:screen)
precondition(!initial.above && flippedAnchor.above)
precondition(!flippedAnchor.frame(for:tall,in:screen).intersects(nearEdge))
precondition(!dragged.adjusted(for:tall,in:screen).above)

let noAssistant = Conversation()
noAssistant.draft = "请核对"
for missing in ["", "archived"] {
    noAssistant.receive(["type":"choices","defaultBot":missing,"members":[["id":"b","name":"项目经理"]]])
    noAssistant.send()
    precondition(noAssistant.bot.isEmpty && !noAssistant.status.isEmpty && outgoing.isEmpty)
}
noAssistant.chooseMember("archived")
precondition(!noAssistant.ready)
noAssistant.chooseMember("b")
precondition(noAssistant.ready && noAssistant.status.isEmpty && noAssistant.memberName == "项目经理")
let model = Conversation()
model.draft = "   哪天评审？   "
model.pick(Selection(app:"日程",quote:"周三",source:.recognized),area:nearEdge,adding:false)
model.send()
precondition(outgoing.isEmpty && !model.expanded)
model.receive(["type":"choices","defaultBot":"a","members":[["id":"b","name":"项目经理"],["id":"a","name":"助理"]]])
precondition(model.bot == "a")
model.correcting = true
model.send()
precondition(outgoing.isEmpty)
model.correcting = false
model.send()
model.send()
model.removeReference()
precondition(outgoing.count == 1 && model.messages.count == 1 && !model.canReselect)
precondition(outgoing[0]["question"] as? String == "哪天评审？" && outgoing[0]["quote"] as? String == "周三" && outgoing[0]["image"] == nil)
precondition(model.messages[0].source == "日程" && model.context.hasContent)
model.receive(["type":"error","text":"服务不可用"])
precondition(!model.expanded && model.sourceDetached && model.draft == "   哪天评审？   " && model.context.quote == "周三")
model.send()
model.receive(["type":"bound"])
model.chooseMember("b")
model.receive(["type":"choices","defaultBot":"b","members":[["id":"b","name":"项目经理"]]])
precondition(model.bot == "a")
model.receive(["type":"accepted"])
model.draft = "还有谁参加？"
model.receive(["type":"accepted"])
precondition(model.draft == "还有谁参加？" && model.messages.count == 1 && !model.context.hasContent)
model.receive(["type":"answer","text":"周三。"])
model.receive(["type":"answer","text":"重复"])
precondition(model.messages.count == 2 && model.ready)
model.send()
precondition(outgoing.count == 3 && outgoing[2]["app"] == nil && outgoing[2]["quote"] == nil)
model.receive(["type":"uncertain","text":"请核对"])
model.send()
precondition(model.messages.count == 2 && !model.ready && !model.canReselect && outgoing.count == 3)
// Size the real SwiftUI hierarchy offscreen, including the AppKit editor.
func measure(_ model: Conversation) -> CGSize {
    let view = NSHostingView(rootView:Chat(model:model,available:screen.size,resize:{ _ in }))
    return view.fittingSize
}
let ui = Conversation()
ui.receive(["type":"choices","defaultBot":"a","members":[["id":"a","name":"助理"],["id":"b","name":"项目经理"]]])
ui.pick(Selection(app:"日程",quote:"评审"),area:nearEdge,adding:false)
let bar = measure(ui)
precondition(bar.width == small.width && bar.height == row.height)
precondition(pointMonogram("云岚山舍\n含早餐\n¥720",index:1) == "云岚")
precondition(pointMonogram("Rose Hill\nBreakfast",index:2) == "RH")
precondition(pointMonogram("…",index:3) == "3")
precondition(ui.stackWidth == 24 && ui.landingCenter == CGPoint(x:54,y:22))
ui.landingID = ui.previewID
precondition(measure(ui) == bar)
ui.inspect(ui.previewID!)
precondition(ui.inspecting && ui.landingID == nil && measure(ui).height > bar.height)
ui.inspect(ui.previewID!)
precondition(measure(ui) == bar)
noAssistant.pick(ui.context,area:nearEdge,adding:false)
noAssistant.draft = ""
precondition(measure(noAssistant).width > bar.width)
ui.chooseMember("b")
precondition(measure(ui).width > bar.width)
ui.draft = "这周项目的发布评审需要准备哪些材料？"
let wide = measure(ui)
precondition(wide.height > bar.height && wide.width > bar.width)
ui.send()
let sent = measure(ui)
precondition(sent.width == InputLayout.conversationWidth && sent.height > wide.height)
ui.receive(["type":"error","text":"稍后再试"])
precondition(measure(ui).height > wide.height && ui.context.quote == "评审")
ui.removeReference()
precondition(!ui.context.hasContent && !ui.sourceDetached)

outgoing.removeAll()
let picked = Conversation()
picked.receive(["type":"choices","defaultBot":"a","members":[["id":"a","name":"助理"]]])
picked.draft = "比较这几处"
let date = Selection(app:"日历",quote:"周一")
let amount = Selection(app:"表格",quote:"100",source:.recognized)
let secondArea = nearEdge.offsetBy(dx:150,dy:26)
let thirdArea = nearEdge.offsetBy(dx:-1000,dy:-50)
var redraws = 0
picked.referencesChanged = { redraws += 1 }
precondition(picked.pick(date,area:nearEdge,adding:false))
let firstID = picked.references[0].id
picked.pickingPending = true
picked.send()
precondition(!picked.ready && outgoing.isEmpty && picked.references.count == 1)
precondition(picked.pick(amount,area:secondArea,adding:false))
picked.pickingPending = false
precondition(picked.references.count == 1 && picked.references[0].area == secondArea && picked.context.quote == "100")
precondition(picked.draft == "比较这几处" && picked.ready)
let amountID = picked.references[0].id
precondition(measure(picked).height == bar.height)
picked.removeReference(firstID)
precondition(redraws == 2 && picked.references[0].id == amountID)
precondition(picked.pick(date,area:thirdArea,adding:true))
precondition(picked.pick(date,area:nearEdge,adding:true))
let lastID = picked.references.last!.id
precondition(picked.references.map(\.area) == [secondArea,thirdArea,nearEdge])
picked.removeReference(lastID)
precondition(redraws == 5 && picked.references.count == 2 && picked.context.quote == "周一")
precondition(!picked.pick(Selection(warning:"无法截图"),area:nearEdge,adding:false))
precondition(picked.selectionNotice.warning == "无法截图" && picked.references.count == 2)
precondition(measure(picked).height > bar.height)
picked.inspect(amountID)
precondition(picked.inspecting && picked.context.source == .recognized)
picked.correcting = true
precondition(!picked.pick(date,area:nearEdge,adding:false) && !picked.ready)
picked.removeReference()
picked.correct(String(repeating:"一",count:picked.correctionLimit+1))
precondition(picked.context.quote == "100")
let uncorrected = picked.thumbnails[0]
picked.correct("1.00")
picked.correcting = false
precondition(picked.references.count == 2 && picked.references[0].selection.quote == "1.00")
precondition(picked.thumbnails[0] !== uncorrected)
let pixels = NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:8,pixelsHigh:8,bitsPerSample:8,
    samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
let png = pixels.representation(using:.png,properties:[:])!
let region = Conversation()
region.receive(["type":"choices","defaultBot":"a","members":[["id":"a","name":"助理"]]])
precondition(region.pick(Selection(png:png),area:nearEdge,adding:false))
precondition(measure(region).height == bar.height)
region.inspect(region.previewID!)
precondition(region.inspecting && measure(region).height > bar.height)
region.removeReference()
precondition(!region.inspecting && region.stackWidth == 0 && region.thumbnails.isEmpty)
precondition(region.pick(Selection(quote:"行程卡片",isCard:true),area:nearEdge,adding:false))
precondition(measure(region) == row)
precondition(picked.pick(Selection(png:png),area:nearEdge,adding:true))
let compact = measure(picked)
precondition(compact == row && picked.stackWidth == 56)
precondition(picked.landingCenter == CGPoint(x:86,y:22))
precondition(picked.thumbnails.count == 3 && picked.thumbnails.last !== picked.preview?.image)
precondition(picked.thumbnails.allSatisfy { $0.size.width == 80 && $0.size.height == 80 })
picked.landingID = picked.previewID
picked.inspect(picked.references.last!.id)
precondition(picked.landingID == nil && measure(picked).height > compact.height)
picked.inspect(amountID)
precondition(measure(picked).height > compact.height)
var submissions = 0
picked.didSubmit = {
    precondition(picked.busy && !picked.canReselect && outgoing.count == submissions)
    submissions += 1
}
picked.landingID = picked.references.last!.id
picked.send()
picked.send()
precondition(submissions == 1 && picked.messages.count == 1 && picked.messages.first?.source == "3 处引用")
precondition(picked.landingID == nil && picked.stackWidth == 0 && picked.messages.first?.thumbnails.count == 3)
let waiting = measure(picked)
picked.receive(["type":"progress","text":""])
precondition(measure(picked) == waiting)
picked.receive(["type":"progress","text":String(repeating:"正在分析所选内容\n",count:6)])
precondition(measure(picked) == waiting)
let ordered = outgoing.last!["references"] as! [[String:String]]
precondition(ordered == [["app":"表格","quote":"1.00"],["app":"日历","quote":"周一"],
                         ["capture":"region","image":png.base64EncodedString()]])
for key in ["app","quote","capture","image"] { precondition(outgoing.last![key] == nil) }
precondition(JSONSerialization.isValidJSONObject(outgoing.last!))
precondition(!picked.pick(date,area:nearEdge,adding:false))
picked.receive(["type":"error","text":"暂时无法发送"])
precondition(picked.draft == "比较这几处" && picked.references.count == 3 && picked.sourceDetached)
precondition(picked.stackWidth == 56 && picked.messages.isEmpty)
picked.send()
precondition(submissions == 2 && outgoing.last!["references"] as? [[String:String]] == ordered)
picked.receive(["type":"accepted"])
precondition(picked.draft.isEmpty && picked.references.isEmpty && picked.previewID == nil)
precondition(picked.thumbnails.isEmpty && picked.messages.first?.thumbnails.count == 3)
picked.receive(["type":"answer","text":"已比较"])
picked.draft = "继续"
picked.send()
precondition(submissions == 3 && outgoing.last!["references"] == nil && outgoing.last!["quote"] == nil)
precondition(picked.messages.first?.thumbnails.count == 3 && picked.messages.last!.thumbnails.isEmpty)
picked.receive(["type":"accepted"])
picked.receive(["type":"answer","text":"继续比较"])
precondition(picked.pick(date,area:nearEdge,adding:false))
precondition(picked.landingCenter == CGPoint(x:57,y:27))

let limits = Conversation()
precondition(limits.pick(Selection(),area:nearEdge,adding:false) && limits.references.isEmpty)
precondition(limits.pick(Selection(requiredPermission:.accessibility),area:nearEdge,adding:false))
precondition(limits.selectionNotice.requiredPermission == .accessibility && limits.references.isEmpty)
limits.permissionGranted(.screenRecording)
precondition(limits.selectionNotice.requiredPermission == .accessibility)
precondition(measure(limits).height > bar.height)
limits.permissionGranted(.accessibility)
precondition(limits.selectionNotice.requiredPermission == nil && measure(limits).height == bar.height)
let recovery = Conversation()
recovery.draft = "比较这两处"
precondition(recovery.pick(date,area:nearEdge,adding:false))
let saved = recovery.previewID
precondition(!recovery.pick(Selection(requiredPermission:.screenRecording,warning:"请授权"),area:secondArea,adding:true))
recovery.permissionGranted(.screenRecording)
precondition(recovery.draft == "比较这两处" && recovery.previewID == saved && recovery.references.count == 1)
precondition(recovery.selectionNotice.requiredPermission == nil && recovery.selectionNotice.warning.isEmpty)
for index in 0..<6 {
    precondition(limits.pick(date,area:nearEdge.offsetBy(dx:CGFloat(index*160),dy:0),adding:true))
    precondition(limits.stackWidth == [24,40,56,72,72,72][index])
    precondition(limits.thumbnails.count == min(index+1,3) && measure(limits).height == bar.height)
}
limits.inspect(limits.references.last!.id)
precondition(measure(limits).height > bar.height)
limits.inspect(limits.references.last!.id)
precondition(!limits.pick(amount,area:thirdArea,adding:true) && limits.references.count == 6)
precondition(!limits.selectionError.isEmpty && measure(limits).width <= InputLayout.conversationWidth)
precondition(measure(limits).height > bar.height)
precondition(limits.pick(Selection(quote:String(repeating:"😀",count:6000)),area:nearEdge,adding:false))
precondition(!limits.pick(amount,area:secondArea,adding:true) && limits.references.count == 1)
precondition(!limits.pick(Selection(png:Data(count:4*1024*1024+1)),area:nearEdge,adding:false))
precondition(limits.context.quote.utf16.count == 12000)
precondition(limits.pick(Selection(png:Data(count:4*1024*1024)),area:nearEdge,adding:false))
precondition(!limits.pick(Selection(png:Data(count:2*1024*1024)),area:secondArea,adding:true))
precondition(limits.references.count == 1)
limits.removeReference()
for index in 0..<4 {
    precondition(limits.pick(Selection(png:png),area:nearEdge.offsetBy(dx:CGFloat(index*160),dy:0),adding:true))
}
precondition(!limits.pick(Selection(png:png),area:thirdArea,adding:true) && limits.references.count == 4)
for item in limits.references { limits.removeReference(item.id) }
precondition(limits.references.isEmpty && limits.previewID == nil && limits.selectionError.isEmpty)

let archived = Conversation()
archived.receive(["type":"choices","defaultBot":"a","members":[["id":"a","name":"助理"]]])
weak var fullImage: NSImage?
autoreleasepool {
    precondition(archived.pick(Selection(png:png),area:nearEdge,adding:false))
    fullImage = archived.preview?.image
    precondition(fullImage != nil)
    for _ in 1..<6 { precondition(archived.pick(date,area:secondArea,adding:true)) }
    archived.draft = "分析这些内容"
    archived.send()
    archived.receive(["type":"accepted"])
}
precondition(fullImage == nil && archived.references.isEmpty)
precondition(archived.messages.first?.referenceCount == 6 && archived.messages.first?.thumbnails.count == 3)
print("passed")
