import AppKit

// Deliberately synthetic data, in a dedicated process and a window behind the user's work.
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(contentRect:NSRect(x:110,y:170,width:480,height:280),
                      styleMask:[.titled,.closable,.resizable],backing:.buffered,defer:false)
window.title = "Fixture Window"
window.backgroundColor = .white
let label = NSTextField(labelWithString:"KTEAM DRAFT 2048")
label.font = NSFont.systemFont(ofSize:28,weight:.bold)
label.textColor = .black
label.frame = NSRect(x:40,y:140,width:400,height:44)
if CommandLine.arguments.contains("payment") {
    // Draw pixels only. There is deliberately no accessibility text here.
    let bitmap = NSImage(size:label.frame.size,flipped:false) { _ in
        ("CONFIRM PAYMENT" as NSString).draw(at:.zero,withAttributes:[.font:label.font!, .foregroundColor:NSColor.black])
        return true
    }
    let view = NSImageView(frame:label.frame)
    view.image = bitmap
    window.contentView!.addSubview(view)
} else {
    window.contentView!.addSubview(label)
}
if CommandLine.arguments.contains("secure") {
    let field = NSSecureTextField(frame:NSRect(x:200,y:25,width:220,height:32))
    field.stringValue = "synthetic"
    window.contentView!.addSubview(field)
}
window.orderBack(nil)
Timer.scheduledTimer(withTimeInterval:1,repeats:false) { _ in
    print(ProcessInfo.processInfo.processIdentifier)
    fflush(stdout)
}
Timer.scheduledTimer(withTimeInterval:60,repeats:false) { _ in app.terminate(nil) }
app.run()
