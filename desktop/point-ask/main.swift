import SwiftUI
import AppKit

func emit(_ event:[String:String]) {
    guard var data = try? JSONSerialization.data(withJSONObject:event,options:.withoutEscapingSlashes) else { return }
    data.append(10)
    FileHandle.standardOutput.write(data)
}

final class PointApp: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let motion = PanelMotion()
    private var anchor: PanelAnchor?
    private weak var host: NSHostingView<Chat>?
    private var dragged = false
    private var quoteArea: CGRect?
    private var closing = false
    private let model = Conversation()
    private var panel: KeyPanel?
    private var returnCard: KeyPanel?
    private var monitor: Any?
    private var highlight: NSPanel?
    private var outside: Any?
    private var reduceMotion: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }

    private func clearHighlight(animated: Bool = false) {
        if let marker = highlight {
            if animated && !reduceMotion {
                NSAnimationContext.runAnimationGroup { context in
                    context.duration = 0.11
                    marker.animator().alphaValue = 0
                } completionHandler: { marker.orderOut(nil) }
            } else { marker.orderOut(nil) }
        }
        highlight = nil
        quoteArea = nil
        if let outside { NSEvent.removeMonitor(outside); self.outside = nil }
    }

    private func highlightQuote(_ area: CGRect, on screen: NSScreen, below: Bool, avoiding card: CGRect) {
        let marker = NSPanel(contentRect:screen.frame,styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false)
        marker.animationBehavior = .none
        marker.isOpaque = false
        marker.backgroundColor = .clear
        marker.ignoresMouseEvents = true
        marker.hasShadow = false
        marker.level = .floating
        marker.collectionBehavior = [.fullScreenAuxiliary,.stationary]
        let mark = PointMark(frame: CGRect(origin:.zero,size:screen.frame.size))
        marker.contentView = mark
        marker.setFrame(screen.frame, display:false)
        mark.show(marker.convertFromScreen(area), selection:model.context, animated:false, labelBelow:below, avoiding:marker.convertFromScreen(card))
        quoteArea = area
        highlight = marker
        marker.orderFrontRegardless()
        // Keep the source visible while typing, never pin it over another document.
        outside = NSEvent.addGlobalMonitorForEvents(matching:[.scrollWheel,.leftMouseDown,.rightMouseDown]) { [weak self] _ in
            self?.clearHighlight()
            self?.model.sourceDetached = true
        }
    }

    private func dismiss() {
        guard !closing else { return }
        closing = true
        motion.stop()
        clearHighlight(animated:true)
        guard !reduceMotion, let panel, host != nil else {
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
                self?.cancelSelection(); return nil
            }
            return event
        }
        model.clearHighlight = { [weak self] in self?.clearHighlight(animated:true) }
        model.dismiss = { [weak self] in self?.dismiss() }
        model.reselect = { [weak self] in self?.select() }
        select()
        emit(["type":"list"])
        DispatchQueue.global().async { [weak self] in
            while let line = readLine() {
                guard let event = try? JSONSerialization.jsonObject(with:Data(line.utf8)) as? [String:Any] else { continue }
                DispatchQueue.main.async { [weak self] in self?.model.receive(event) }
            }
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }
    private func cancelSelection() {
        guard let card = returnCard else { dismiss(); return }
        returnCard = nil
        let overlay = panel
        panel = card
        overlay?.orderOut(nil)
        NSCursor.arrow.set()
        model.sourceDetached = model.context.hasContent
        card.makeKeyAndOrderFront(nil)
        if let editor = model.editor { card.makeFirstResponder(editor) }
    }

    func windowDidResignKey(_ notification: Notification) {
        guard let overlay = notification.object as? KeyPanel, overlay.contentView is Picker else { return }
        DispatchQueue.main.async { [weak self, weak overlay] in
            if let overlay, self?.panel === overlay, overlay.isVisible, !overlay.isKeyWindow {
                self?.cancelSelection()
            }
        }
    }

    private func select() {
        guard model.canReselect, !closing, returnCard == nil else { return }
        if let panel {
            motion.finish(panel)
            returnCard = panel
        }
        model.correcting = false
        clearHighlight()
        panel?.orderOut(nil)
        guard let screen = NSScreen.screens.first(where:{$0.frame.contains(NSEvent.mouseLocation)}) ?? NSScreen.main else { NSApp.terminate(nil);return }
        let picker = Picker(frame:NSRect(origin:.zero,size:screen.frame.size))
        picker.cancel = { [weak self] in self?.cancelSelection() }
        picker.choose = { [weak self] selection,area in self?.chat(selection,area,screen) }
        let overlay = KeyPanel(screen.frame,overlay:true)
        panel = overlay
        overlay.delegate = self
        overlay.contentView = picker
        overlay.setFrame(screen.frame,display:true)
        overlay.makeKeyAndOrderFront(nil)
        overlay.makeFirstResponder(picker)
        picker.start()
    }
    private func chat(_ selection:Selection,_ area:CGRect,_ screen:NSScreen) {
        let overlay = panel
        returnCard = nil
        model.context = selection
        model.sourceDetached = false
        model.inspecting = false
        let visible = screen.visibleFrame.insetBy(dx:10,dy:10)
        let card = KeyPanel(.zero,overlay:false)
        card.title = "KTeam 随处问"
        card.animationBehavior = .none
        let view = NSHostingView(rootView: Chat(model:model, available:visible.size) { [weak self, weak card] size in
            guard let self, let card, self.panel === card else { return }
            self.fit(size)
        })
        let size = view.fittingSize
        let placement = PanelAnchor(area:area, in:visible, size:size)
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
        view.autoresizingMask = [.minYMargin, .maxXMargin]
        surface.addSubview(view)
        host = view
        panel = card
        card.setFrame(frame, display:false)
        card.contentView = surface
        card.delegate = self
        if !selection.quote.isEmpty { highlightQuote(area, on:screen, below:placement.above, avoiding:frame) }
        if !reduceMotion {
            card.alphaValue = 0
            card.setFrameOrigin(CGPoint(x:frame.minX, y:frame.minY + (placement.above ? -6 : 6)))
        }
        card.makeKeyAndOrderFront(nil)
        overlay?.orderOut(nil)
        if let editor = model.editor, editor.window === card { card.makeFirstResponder(editor) }
        NSAnimationContext.runAnimationGroup { context in
            context.duration = reduceMotion ? 0 : 0.12
            card.animator().alphaValue = 1
        }
        motion.move(card, to:frame, duration:0.16)
    }

    func windowWillMove(_ notification: Notification) {
        guard let panel, !(panel.contentView is Picker) else { return }
        motion.finish(panel)
        dragged = true
    }

    private func fit(_ size: CGSize) {
        guard let panel, let host, let screen = panel.screen, !closing,
              size.width > 0, size.height > 0 else { return }
        // A single willMove may span many didMove notifications. Use the
        // settled frame rather than the first pixel of the drag.
        if dragged {
            anchor = PanelAnchor(moved:panel.frame)
            dragged = false
        }
        let bounds = screen.visibleFrame.insetBy(dx:10,dy:10)
        guard let anchor = anchor?.adjusted(for:size,in:bounds) else { return }
        let flip = self.anchor?.above != anchor.above
        self.anchor = anchor
        let frame = anchor.frame(for:size, in:bounds)
        if let marker = highlight, let area = quoteArea, let mark = marker.contentView as? PointMark,
           marker.screen === screen, frame != panel.frame {
            mark.show(marker.convertFromScreen(area), selection:model.context, animated:true,
                      labelBelow:anchor.above, avoiding:marker.convertFromScreen(frame))
        }
        // Measure at the destination size so neither line wrapping nor the
        // text input client changes while the window grows around the editor.
        host.frame = CGRect(x:0, y:panel.frame.height-frame.height, width:frame.width, height:frame.height)
        let expanding = frame.height - panel.frame.height > 96
        motion.move(panel, to:frame, duration:flip ? 0 : expanding ? 0.23 : 0.14)
    }
}
let application = NSApplication.shared
let delegate = PointApp()
application.setActivationPolicy(.accessory)
application.delegate = delegate
application.run()
