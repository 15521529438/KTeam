import AppKit

// Exercise the AppKit drag object offscreen, using a private pasteboard and
// a renamed application in the fixture's temporary directory.
_ = NSApplication.shared.setActivationPolicy(.prohibited)
let root = URL(fileURLWithPath:CommandLine.arguments[0]).deletingLastPathComponent()
let app = root.appendingPathComponent("KTeam 测试.app",isDirectory:true)
let helper = app.appendingPathComponent("Contents/Helpers/KTeamPoint")
try! FileManager.default.createDirectory(at:helper.deletingLastPathComponent(),withIntermediateDirectories:true)
try! Data().write(to:helper)
let id = "com.kteam.desktop"
let owner = PointPermission.owner(identifier:id,app:app,executable:helper)!
precondition(owner == app.resolvingSymlinksInPath())
precondition(PointPermission.owner(identifier:"other",app:app,executable:helper) == nil)
precondition(PointPermission.owner(identifier:id,app:app,executable:root.appendingPathComponent("KTeamPoint")) == nil)
precondition(PointPermission.owner(identifier:id,app:root,executable:helper) == nil)
precondition(PointPermission.owner(identifier:id,app:URL(string:"https://example.com/test.app"),executable:helper) == nil)
precondition(PointPermission.request(["type":"permission","permission":"automation"]) == nil)
precondition(PointPermission.request(["type":"permission","permission":"accessibility","path":app.path]) == nil)
precondition(PointPermission.request(["type":"ask","permission":"accessibility"]) == nil)
precondition(PointPermission.accessibility.pane.absoluteString == "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
precondition(PointPermission.screenRecording.pane.absoluteString == "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")

for permission in [PointPermission.accessibility,.screenRecording] {
    precondition(PointPermission.request(["type":"permission","permission":permission.rawValue]) == permission)
    var closed = 0
    let panel = KeyPanel(CGRect(origin:.zero,size:PermissionCard.size),overlay:false)
    panel.takesFocus = false
    let card = PermissionCard(appURL:owner,permission:permission) { closed += 1 }
    panel.contentView = card
    precondition(!panel.canBecomeKey)
    let point = CGPoint(x:card.dragFrame.midX,y:card.dragFrame.midY)
    precondition(card.hitTest(point) === card)
    let item = card.dragItem()
    precondition(item.draggingFrame == card.dragFrame && item.item as? URL == owner)
    let pasteboard = NSPasteboard.withUniqueName()
    defer { pasteboard.releaseGlobally() }
    precondition(pasteboard.writeObjects([item.item as! NSURL]))
    let url = pasteboard.string(forType:.fileURL).flatMap { URL(string:$0) }
    precondition(url?.standardizedFileURL == owner.standardizedFileURL)
    for button in card.subviews.compactMap({ $0 as? NSButton }) {
        let hit = card.hitTest(CGPoint(x:button.frame.midX,y:button.frame.midY))
        precondition(hit === button || hit?.superview === button)
    }
    card.showRestartHint()
    precondition(!card.dragging && closed == 0 && card.hitTest(point) === card)
    card.setGranted()
    card.setGranted()
    precondition(card.hitTest(point) !== card && !card.dragging)
    let dismiss = card.subviews.compactMap({$0 as? NSButton}).first { $0.toolTip == "关闭" }!
    dismiss.performClick(nil)
    precondition(closed == 1)
}

var state = PermissionProgress()
precondition(state.update(elapsed:0,front:false,dragging:false,granted:false) == .wait)
precondition(state.update(elapsed:1,front:true,dragging:false,granted:false) == .show)
precondition(state.update(elapsed:2,front:true,dragging:true,granted:true) == .wait)
precondition(state.update(elapsed:3,front:true,dragging:false,granted:false) == .show)
precondition(state.update(elapsed:4,front:false,dragging:false,granted:false) == .hide)
precondition(state.update(elapsed:9,front:true,dragging:false,granted:false) == .show)
precondition(state.update(elapsed:10,front:true,dragging:false,granted:true) == .confirm)
var revoked = state
precondition(revoked.update(elapsed:11,front:true,dragging:false,granted:false) == .cancel)
precondition(state.update(elapsed:10.5,front:true,dragging:false,granted:true) == .wait)
precondition(state.update(elapsed:11,front:true,dragging:false,granted:true) == .finish)
var timeout = PermissionProgress()
precondition(timeout.update(elapsed:9,front:false,dragging:false,granted:false) == .cancel)
for screen in [CGRect(x:0,y:30,width:1280,height:780),CGRect(x:-980,y:-360,width:980,height:710)] {
    let settings = CGRect(x:screen.minX+30,y:screen.minY+125,width:820,height:560)
    let guide = PermissionGuide.placement(settings:settings,visible:screen)
    precondition(screen.contains(guide) && guide.midX > settings.midX)
    precondition(guide.maxX < settings.maxX-65 && guide.maxY < settings.midY)
    precondition(screen.contains(PermissionGuide.placement(settings:nil,visible:screen)))
    precondition(screen.contains(PermissionGuide.placement(settings:settings.offsetBy(dx:280,dy:-180),visible:screen)))
}
print("passed")
