import AppKit
import CoreText

// Only synthetic pixels. The probe never opens a window or asks for TCC access.
let wps = "com.kingsoft.wpsoffice.mac"
precondition(CanvasKind.allowed(bundle:wps,title:"Quarter.xlsx") == .sheet)
precondition(CanvasKind.allowed(bundle:wps,title:"工作簿1") == .sheet)
precondition(CanvasKind.allowed(bundle:wps,title:"Report.pptx") == .slide)
precondition(CanvasKind.allowed(bundle:"com.microsoft.Excel",title:"Book1") == .sheet)
precondition(CanvasKind.allowed(bundle:"com.microsoft.Powerpoint",title:"Presentation1") == .slide)
precondition(CanvasKind.allowed(bundle:"com.tencent.xinWeChat",title:"微信") == .bubble)
precondition(CanvasKind.allowed(bundle:"com.tencent.xinWeChat",title:"Settings") == nil)
precondition(CanvasKind.allowed(bundle:"test.browser",title:"Report.pptx") == nil)
precondition(CanvasKind.allowed(bundle:"test.browser",title:"微信") == nil)
precondition(CanvasKind.allowed(bundle:wps,title:"Quarter.xlsx.docx") == nil)
precondition(CanvasKind.allowed(bundle:wps,title:"Report.docx") == nil)
precondition(CanvasKind.allowed(bundle:"com.microsoft.Excel",title:"Report.pptx") == nil)

var message = MessageText()
message.append("计划：周五上线",at:CGRect(x:12,y:10,width:151,height:14))
message.append("\u{e001}",at:CGRect(x:226,y:10,width:12,height:14))
message.append("回复",at:CGRect(x:12,y:43,width:24,height:16))
message.append("@项目组",at:CGRect(x:36,y:43,width:50,height:16))
message.append("@项目组",at:CGRect(x:36,y:43,width:50,height:16))
message.append("：收到",at:CGRect(x:86,y:43,width:48,height:16))
message.append("🙂",at:CGRect(x:134,y:38,width:24,height:24))
precondition(message.quote == "计划：周五上线\n回复@项目组：收到🙂")

func bitmap(_ width:Int, _ height:Int, _ background:CGFloat = 1) -> CGContext {
    let c = CGContext(data:nil,width:width,height:height,bitsPerComponent:8,bytesPerRow:0,
                      space:CGColorSpaceCreateDeviceRGB(),bitmapInfo:CGImageAlphaInfo.noneSkipLast.rawValue)!
    c.setFillColor(gray:background,alpha:1)
    c.fill(CGRect(x:0,y:0,width:width,height:height))
    return c
}

for (background,fill) in [(0.97,0.92),(0.12,0.28)] {
    let c = bitmap(400,260,background)
    c.setFillColor(gray:fill,alpha:1)
    c.fill(CGRect(x:40,y:150,width:282,height:76))
    c.fill(CGRect(x:40,y:30,width:225,height:80))
    c.setFillColor(gray:0,alpha:1)
    c.fill(CGRect(x:94,y:186,width:12,height:18))
    let img = c.makeImage()!
    let pixels = CanvasPixels(img,scale:2)!
    let expected = CGRect(x:40,y:34,width:282,height:76)
    precondition(pixels.filledBox(at:CGPoint(x:100,y:65)) == expected)
    precondition(pixels.filledBox(at:CGPoint(x:230,y:85)) == expected)
    precondition(pixels.filledBox(at:CGPoint(x:175,y:124)) == nil)
    precondition(pixels.filledBox(at:CGPoint(x:175,y:169)) == CGRect(x:40,y:150,width:225,height:80))
    precondition(pixels.filledBox(at:CGPoint(x:360,y:221)) == nil)
    precondition(LocalRecognition.read(img,area:CGRect(x:0,y:0,width:200,height:130),
                                      point:CGPoint(x:87,y:62),kind:.bubble) == nil)
}

let sheet = bitmap(880,360)
sheet.setFillColor(gray:0.88,alpha:1)
for x in stride(from:0,to:880,by:110) { sheet.fill(CGRect(x:x,y:0,width:2,height:360)) }
for y in stride(from:0,to:360,by:40) { sheet.fill(CGRect(x:0,y:y,width:880,height:2)) }
let font = CTFontCreateWithName("Helvetica" as CFString,24,nil)
for (x,number) in [(152,"120"),(258,"1411"),(367,"3702")] {
    let line = CTLineCreateWithAttributedString(NSAttributedString(string:number,attributes:[.font:font]))
    sheet.textPosition = CGPoint(x:x,y:172)
    CTLineDraw(line,sheet)
}
let grid = sheet.makeImage()!
let pixels = CanvasPixels(grid,scale:2)!
let box = pixels.cell(at:CGPoint(x:240,y:180))!
precondition(box.width == 110 && box.height == 40)
precondition(box == pixels.cell(at:CGPoint(x:283,y:180)))
precondition(box != pixels.cell(at:CGPoint(x:364,y:180)))
precondition(box != pixels.cell(at:CGPoint(x:240,y:230)))
let area = CGRect(x:-500,y:130,width:440,height:180)
let value = LocalRecognition.read(grid,area:area,point:CGPoint(x:-380,y:220),kind:.sheet)
precondition(value?.text == "1411" && value?.frame.width == 55 && value?.frame.height == 20)
precondition(LocalRecognition.read(grid,area:area,point:CGPoint(x:-380,y:240),kind:.sheet) == nil)
precondition(LocalRecognition.read(grid,area:area,point:CGPoint(x:200,y:40),kind:.sheet) == nil)
precondition(LocalRecognition.read(grid,area:area,point:CGPoint(x:-360,y:220),kind:.slide)?.text == "1411")
precondition(LocalRecognition.read(grid,area:area,point:CGPoint(x:-185,y:255),kind:.slide) == nil)
// A second ordinary click wins even if the first lookup is still resolving.
// Appended targets and removals keep their input order across displays.
let picks = PointPickOrder()
let priorArea = CGRect(x:-245,y:160,width:128,height:32)
let priorPoint = CGPoint(x:-220,y:172)
precondition(picks.canSkipLookup(at:priorPoint,pinned:[priorArea]))
precondition(!picks.canSkipLookup(at:.zero,pinned:[priorArea]))
var pending = false
picks.pendingChanged = { pending = $0 }
var applied = [String]()
picks.press()
precondition(pending)
let slow = picks.release(adding:false)
picks.press()
let replacement = picks.release(adding:false)
picks.press()
precondition(!picks.canSkipLookup(at:priorPoint,pinned:[priorArea]))
let extra = picks.release(adding:true)
picks.press()
let remove = picks.release(adding:true)
picks.resolve(extra) { applied.append("add") }
picks.resolve(slow) { preconditionFailure("superseded click") }
picks.resolve(extra) { preconditionFailure("duplicate") }
picks.resolve(remove) { applied.append("remove") }
precondition(applied.isEmpty && pending)
picks.resolve(replacement) { applied.append("replace") }
precondition(applied == ["replace","add","remove"] && !pending)
precondition(picks.canSkipLookup(at:priorPoint,pinned:[priorArea]))
picks.press()
let cancelled = picks.release(adding:true)
picks.cancel()
picks.resolve(cancelled) { preconditionFailure("after dismissal") }
precondition(!pending)
print("passed")
