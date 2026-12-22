import SwiftUI
import AppKit

func emit(_ event:[String:Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject:event,options:.withoutEscapingSlashes) else { return }
    data.append(10)
    FileHandle.standardOutput.write(data)
}

final class PointApp: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let motion = PanelMotion()
    private let flight = PointFlight()
    private var anchor: PanelAnchor?
    private weak var host: NSHostingView<Chat>?
    private var dragged = false
    private var closing = false
    private let model = Conversation()
    private var panel: KeyPanel?
    private var overlays: [KeyPanel] = []
    private let order = PointPickOrder()
    private var monitor: Any?
    private var guide:PermissionGuide?
    private var permissionOnly = false
    private var resumeTarget:NSRunningApplication?
    private var reduceMotion: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }

    private func stopPicking() {
        flight.stop()
        model.landingID = nil
        order.cancel()
        for overlay in overlays {
            (overlay.contentView as? Picker)?.stop()
            overlay.delegate = nil
            overlay.orderOut(nil)
        }
        overlays.removeAll()
        panel?.level = .floating
        NSCursor.arrow.set()
    }

    private func submitted() {
        stopPicking()
        // Size the content before the next display pass. Otherwise the first
        // frame of the outgoing question is clipped by the old single row.
        guard let host else { return }
        host.layoutSubtreeIfNeeded()
        fit(host.fittingSize)
    }

    private func dismiss() {
        guard !closing else { return }
        closing = true
        guide?.stop()
        guide = nil
        motion.stop()
        stopPicking()
        guard !reduceMotion, let panel, panel.isVisible else {
            NSApp.terminate(nil); return
        }
        panel.ignoresMouseEvents = true
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.13
            panel.animator().alphaValue = 0
        } completionHandler: { NSApp.terminate(nil) }
    }

    func applicationDidFinishLaunching(_ notification:Notification) {
        monitor = NSEvent.addLocalMonitorForEvents(matching:.keyDown) { [weak self] event in
            if self?.closing == true { return nil }
            if event.keyCode == 53 && (event.window?.firstResponder as? NSTextView)?.hasMarkedText() != true {
                if self?.guide != nil { self?.finishPermission(false); return nil }
                self?.cancelSelection(); return nil
            }
            if event.keyCode == 49, let self, event.window === self.panel, !self.overlays.isEmpty,
               event.modifierFlags.intersection([.command,.option,.control,.shift]).isEmpty,
               !self.order.pending, self.model.references.isEmpty, self.model.draft.isEmpty,
               let editor = self.model.editor, event.window?.firstResponder === editor, !editor.hasMarkedText() {
                self.stopPicking()
                return nil
            }
            return event
        }
        order.pendingChanged = { [weak self] in self?.model.pickingPending = $0 }
        model.didSubmit = { [weak self] in self?.submitted() }
        model.referencesChanged = { [weak self] in self?.refreshMarks() }
        model.dismiss = { [weak self] in self?.dismiss() }
        model.reselect = { [weak self] in self?.select() }
        model.requestPermission = { [weak self] permission in self?.openPermission(permission) }
        let args = CommandLine.arguments
        if args.count == 1 {
            select()
            emit(["type":"list"])
        } else {
            guard args.count == 3, args[1] == "--permission", let permission = PointPermission(rawValue:args[2]) else { exit(1) }
            permissionOnly = true
            openPermission(permission,fromSettings:true)
        }
        DispatchQueue.global().async { [weak self] in
            while let line = readLine() {
                guard let event = try? JSONSerialization.jsonObject(with:Data(line.utf8)) as? [String:Any] else { continue }
                DispatchQueue.main.async { [weak self] in
                    guard let self, !self.closing else { return }
                    if let permission = PointPermission.request(event) {
                        self.openPermission(permission,fromSettings:true)
                    } else if event["type"] as? String == "dismiss" {
                        self.dismiss()
                    } else if !self.permissionOnly { self.model.receive(event) }
                }
            }
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }

    private func openPermission(_ permission:PointPermission, fromSettings:Bool = false) {
        guard !closing else { return }
        if let guide, guide.permission == permission {
            if !guide.open() { permissionError(permission) }
            return
        }
        if guide == nil {
            resumeTarget = !fromSettings && !overlays.isEmpty ? NSWorkspace.shared.frontmostApplication : nil
            if let panel { motion.finish(panel); panel.orderOut(nil) }
            // The full-screen picker must release the mouse before the user
            // can drag into System Settings. Discard any outstanding lookups.
            stopPicking()
        }
        guide?.stop()
        guard let app = PointPermission.runningApp else {
            if permissionOnly { exit(1) }
            permissionError(permission)
            return
        }
        let next = PermissionGuide(app:app,permission:permission) { [weak self] granted in
            self?.finishPermission(granted)
        }
        guide = next
        if permission.granted { finishPermission(true) }
        else if !next.open() { permissionError(permission) }
    }

    private func permissionError(_ permission:PointPermission) {
        guide?.stop()
        let alert = NSAlert()
        alert.messageText = "无法打开授权引导"
        alert.informativeText = "请在系统设置的「隐私与安全性」中打开「" + permission.title + "」，允许 KTeam 访问。"
        alert.runModal()
        finishPermission(false)
    }

    private func finishPermission(_ granted:Bool) {
        let permission = guide?.permission
        guide?.stop()
        guide = nil
        guard !closing else { return }
        if permissionOnly { dismiss(); return }
        emit(["type":"permissionChanged"])
        if granted, let permission { model.permissionGranted(permission) }
        let target = resumeTarget
        resumeTarget = nil
        let front = NSWorkspace.shared.frontmostApplication
        if granted, let target, !target.isTerminated, model.canReselect,
           front == target || (front?.bundleIdentifier == "com.apple.systempreferences" &&
                               target.activate(options:[.activateIgnoringOtherApps])) {
            // Rebuild pickers to recheck trust. Never repeat the old click or
            // take a screenshot automatically after a permission change.
            select()
            if let panel { showComposer(panel); refreshMarks() }
            return
        }
        if let panel {
            model.sourceDetached = !model.references.isEmpty
            showComposer(panel)
        } else if let screen = NSScreen.main {
            chat(Selection(),.zero,screen,adding:false,launching:true)
        } else { dismiss() }
    }

    private func focus(_ card:KeyPanel) {
        if !card.isKeyWindow { card.makeKeyAndOrderFront(nil) }
        if let editor = model.editor, editor.window === card, card.firstResponder !== editor {
            card.makeFirstResponder(editor)
        }
    }

    private func cancelSelection() {
        // Esc from an explicit reselect restores the draft and the old references.
        guard let panel, !panel.isVisible, !overlays.isEmpty else { dismiss(); return }
        stopPicking()
        model.sourceDetached = !model.references.isEmpty
        focus(panel)
    }

    func windowDidResignKey(_ notification:Notification) {
        guard let window = notification.object as? KeyPanel else { return }
        DispatchQueue.main.async { [weak self,weak window] in
            guard let self, !self.closing, !self.overlays.isEmpty, let window, window.isVisible,
                  !window.isKeyWindow, self.panel?.isKeyWindow != true, NSApp.keyWindow == nil else { return }
            if window === self.panel {
                self.stopPicking()
                self.model.sourceDetached = !self.model.references.isEmpty
            } else if self.overlays.contains(window) { self.cancelSelection() }
        }
    }

    private func refreshMarks(avoiding frame:CGRect? = nil) {
        guard !overlays.isEmpty else { return }
        let marks = model.references.map { ($0.id,$0.area,$0.selection) }
        let avoid = frame ?? (panel?.isVisible == true ? panel?.frame : nil)
        for overlay in overlays {
            (overlay.contentView as? Picker)?.pin(marks,below:anchor?.above == true,avoiding:avoid)
        }
    }

    private func select() {
        guard model.canReselect, !closing, guide == nil, !permissionOnly, !order.pending else { return }
        if let panel {
            motion.finish(panel)
            panel.orderOut(nil)
        }
        stopPicking()
        let screens = NSScreen.screens
        guard let first = screens.first(where:{$0.frame.contains(NSEvent.mouseLocation)}) ?? NSScreen.main else {
            dismiss(); return
        }
        for screen in screens {
            let picker = Picker(frame:CGRect(origin:.zero,size:screen.frame.size))
            picker.order = order
            picker.cancel = { [weak self] in self?.cancelSelection() }
            picker.requestPermission = model.requestPermission
            picker.allowsPick = { [weak self] in self?.model.canReselect == true && self?.closing == false }
            picker.composer = { [weak self] in
                guard let panel = self?.panel, panel.isVisible else { return nil }
                return panel.frame
            }
            picker.unpick = { [weak self] point in
                guard let self, let hit = self.model.references.last(where:{ $0.area.contains(point) }) else { return false }
                self.model.removeReference(hit.id)
                if let panel = self.panel { self.showComposer(panel) }
                return true
            }
            picker.choose = { [weak self] value,area,adding,point in
                self?.chat(value,area,screen,adding:adding,point:point)
            }
            let overlay = KeyPanel(screen.frame,overlay:true)
            overlays.append(overlay)
            overlay.takesFocus = screen === first
            overlay.delegate = self
            overlay.contentView = picker
            overlay.setFrame(screen.frame,display:true)
            if overlay.takesFocus {
                overlay.makeKeyAndOrderFront(nil)
                overlay.makeFirstResponder(picker)
            } else { overlay.orderFrontRegardless() }
            picker.start()
        }
        refreshMarks()
        // Leave the picker in charge of the A permission shortcut on first use.
        if panel == nil, (overlays.first?.contentView as? Picker)?.trusted == true {
            chat(Selection(),.zero,first,adding:false,launching:true)
        }
    }

    private func showComposer(_ card:KeyPanel) {
        // Keep all pointer surfaces behind the input panel. A click outside it
        // should never steal its text selection or interrupt an input method.
        for overlay in overlays { overlay.takesFocus = false }
        card.level = overlays.isEmpty ? .floating : NSWindow.Level(rawValue:NSWindow.Level.floating.rawValue+1)
        focus(card)
    }

    private func animatePick(from point:CGPoint) {
        guard !reduceMotion, let panel, let item = model.references.last else { return }
        let count = model.references.count
        let image = count <= model.thumbnails.count ? model.thumbnails[count-1] : pointThumbnail(item.selection,index:count)
        let id = item.id
        model.landingID = id
        flight.fly(image,from:point,destination:{ [weak model,weak panel] in
            guard let model, model.landingID == id, let panel, panel.isVisible else { return nil }
            let frame = panel.frame
            let center = model.landingCenter
            return CGPoint(x:frame.minX+center.x,y:frame.minY+center.y)
        },landed:{ [weak model] in
            if model?.landingID == id { model?.landingID = nil }
        })
    }

    private func chat(_ selection:Selection,_ area:CGRect,_ screen:NSScreen,adding:Bool,
                      point:CGPoint? = nil,launching:Bool = false) {
        guard !closing, model.canReselect else { return }
        let accepted = model.pick(selection,area:area,adding:adding)
        let visible = screen.visibleFrame.insetBy(dx:10,dy:10)
        if !launching && !selection.hasContent && selection.requiredPermission == nil && selection.warning.isEmpty {
            stopPicking()
            model.sourceDetached = !model.references.isEmpty
        }
        defer {
            if accepted, selection.hasContent, let point {
                animatePick(from:selection.png == nil ? point : CGPoint(x:area.midX,y:area.midY))
            }
        }
        if let panel, let host {
            showComposer(panel)
            guard accepted else { return }
            let size = host.fittingSize
            if adding || selection.isCard {
                let current = dragged ? PanelAnchor(moved:panel.frame) : anchor
                anchor = panel.screen === screen ? current : PanelAnchor(dockedIn:visible)
            } else {
                anchor = PanelAnchor(area:area,in:visible,size:size)
            }
            dragged = false
            fit(size,on:screen)
            return
        }
        let card = KeyPanel(.zero,overlay:false)
        card.title = "KTeam 随处问"
        card.animationBehavior = .none
        let view = NSHostingView(rootView: Chat(model:model, available:visible.size) { [weak self, weak card] size in
            guard let self, let card, self.panel === card else { return }
            self.fit(size)
        })
        let size = view.fittingSize
        let placement = launching ? PanelAnchor(dockedIn:visible) : PanelAnchor(area:area,in:visible,size:size)
        dragged = false
        anchor = placement
        let frame = placement.frame(for:size, in:visible)
        let surface = NSView(frame:CGRect(origin:.zero, size:frame.size))
        surface.wantsLayer = true
        surface.layer?.cornerRadius = 21
        surface.layer?.cornerCurve = .continuous
        surface.layer?.masksToBounds = true
        surface.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
        surface.layer?.borderWidth = 0.75
        surface.layer?.borderColor = NSColor.labelColor.withAlphaComponent(0.09).cgColor
        view.frame = surface.bounds
        model.bottomAligned = placement.above
        view.autoresizingMask = [placement.above ? .maxYMargin : .minYMargin, .maxXMargin]
        surface.addSubview(view)
        host = view
        panel = card
        card.setFrame(frame, display:false)
        card.contentView = surface
        card.delegate = self
        refreshMarks(avoiding:frame)
        if !reduceMotion {
            card.alphaValue = 0
            card.setFrameOrigin(CGPoint(x:frame.minX, y:frame.minY + (placement.above ? -6 : 6)))
        }
        showComposer(card)
        NSAnimationContext.runAnimationGroup { context in
            context.duration = reduceMotion ? 0 : 0.12
            card.animator().alphaValue = 1
        }
        motion.move(card, to:frame, duration:0.16)
    }

    func windowWillMove(_ notification: Notification) {
        guard let panel, notification.object as? KeyPanel === panel else { return }
        motion.finish(panel)
        dragged = true
    }

    private func fit(_ size: CGSize,on destination:NSScreen? = nil) {
        guard let panel, let host, let screen = destination ?? panel.screen, !closing,
              size.width > 0, size.height > 0 else { return }
        if dragged {
            anchor = PanelAnchor(moved:panel.frame)
            dragged = false
        }
        let bounds = screen.visibleFrame.insetBy(dx:10,dy:10)
        guard var anchor = anchor?.adjusted(for:size,in:bounds) else { return }
        if !overlays.isEmpty && !model.busy && (model.references.count > 1 || model.context.isCard) {
            let areas = model.references.map(\.area).filter { $0.intersects(bounds) }
            anchor = anchor.keepingClear(of:areas,size:size,in:bounds)
        }
        let flip = self.anchor?.above != anchor.above
        self.anchor = anchor
        let frame = anchor.frame(for:size, in:bounds)
        refreshMarks(avoiding:frame)
        model.bottomAligned = anchor.above
        host.autoresizingMask = [anchor.above ? .maxYMargin : .minYMargin, .maxXMargin]
        host.frame = CGRect(x:0,y:anchor.above ? 0 : panel.frame.height-frame.height,width:frame.width,height:frame.height)
        let expanding = frame.height - panel.frame.height > 96
        let jump = destination != nil && (panel.screen !== screen || abs(frame.midX-panel.frame.midX) > 520 ||
                                         abs(frame.midY-panel.frame.midY) > 360)
        motion.move(panel, to:frame, duration:flip || jump ? 0 : expanding ? 0.23 : 0.14)
    }
}

if CommandLine.arguments.dropFirst() == ["--voice-option"] {
    VoiceOption.run()
}

if CommandLine.arguments.dropFirst().first == "--assist-application-index" {
    guard CommandLine.arguments.count == 2 else { exit(1) }
    AssistApplication.serveIndex()
    exit(0)
}

if CommandLine.arguments.dropFirst().first == "--assist-application-source" {
    emit(AssistApplication.sourceCredential(Array(CommandLine.arguments.dropFirst(2)),
                                            trustedParent:PointPermission.runningApp != nil))
    exit(0)
}

if let mode = CommandLine.arguments.dropFirst().first, mode == "--assist-application-check" || mode == "--assist-application" {
    let inspect = mode == "--assist-application-check"
    emit(AssistApplication.run(Array(CommandLine.arguments.dropFirst(2)),inspect:inspect,
                               trustedParent:inspect || PointPermission.runningApp != nil))
    exit(0)
}

if CommandLine.arguments.dropFirst().first == "--assist-guide" {
    AssistGuide.run(Array(CommandLine.arguments.dropFirst(2)))
}

if CommandLine.arguments.dropFirst().first == "--assist-stream" {
    AssistStream.run(Array(CommandLine.arguments.dropFirst(2)))
}

if CommandLine.arguments.dropFirst().first == "--assist-video-jpeg" {
    guard CommandLine.arguments.count == 2 else { exit(1) }
    WindowVideoDecoder.run()
}

if CommandLine.arguments.dropFirst().first == "--assist" {
    emit(AssistCapture.run(Array(CommandLine.arguments.dropFirst(2))))
    exit(0)
}

let application = NSApplication.shared
let delegate = PointApp()
application.setActivationPolicy(.accessory)
application.delegate = delegate
application.run()
