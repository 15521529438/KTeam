import AppKit
import SwiftUI

// Exercise the native composer without a window, microphone or desktop access.
var outgoing = [[String:String]]()
func emit(_ event:[String:String]) { outgoing.append(event) }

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
model.context = Selection(app:"日程",quote:"周三",source:.recognized)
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
precondition(outgoing[0]["question"] == "哪天评审？" && outgoing[0]["quote"] == "周三" && outgoing[0]["image"] == nil)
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
_ = NSApplication.shared.setActivationPolicy(.prohibited)
func measure(_ model: Conversation) -> CGSize {
    let view = NSHostingView(rootView:Chat(model:model,available:screen.size,resize:{ _ in }))
    return view.fittingSize
}
let ui = Conversation()
ui.receive(["type":"choices","defaultBot":"a","members":[["id":"a","name":"助理"],["id":"b","name":"项目经理"]]])
ui.context = Selection(app:"日程",quote:"评审")
let bar = measure(ui)
precondition(bar.width == small.width && bar.height < 50)
noAssistant.context = ui.context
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
print("passed")
