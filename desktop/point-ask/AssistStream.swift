import AppKit
import Carbon.HIToolbox
import CoreMedia
import ScreenCaptureKit

// One helper per authorized window. It has no window-switch command and
// starts streaming only when the first frame is requested.
enum AssistStream {
    enum Failure:Error { case invalid, changed }
    static func run(_ arguments:[String]) -> Never {
        guard #available(macOS 14.2,*), arguments.count == 2,
              let pid = pid_t(arguments[0]), pid > 0,
              let id = CGWindowID(arguments[1]), id > 0 else { fail() }
        Task.detached {
            do {
                try await serve(pid:pid,id:id)
                exit(0)
            } catch Failure.changed { fail(changed:true) }
            catch { fail() }
        }
        dispatchMain()
    }

    private static func fail(changed:Bool = false) -> Never {
        let reply = changed ? "{\"failed\":true,\"changed\":true}\n" : "{\"failed\":true}\n"
        try? FileHandle.standardOutput.write(contentsOf:Data(reply.utf8))
        exit(1)
    }

    @available(macOS 14.2,*)
    private static func serve(pid:pid_t,id:CGWindowID) async throws {
        var owner:NSDictionary?
        var source:WindowFeed?
        while let command = readLine(strippingNewline:false) {
            let requested = mach_absolute_time()
            guard command == "check\n" || command == "frame\n" else { throw Failure.invalid }
            // Missing permission before binding means this transport is
            // unavailable. Losing it after binding invalidates the session.
            if owner == nil && !CGPreflightScreenCaptureAccess() { throw Failure.invalid }
            guard source?.frames.active != false,
                  var row = AssistCapture.streamTarget(pid:pid,id:id) else { throw Failure.changed }
            if owner == nil { owner = row as NSDictionary }
            guard let original = owner, original.isEqual(to:row) else { throw Failure.changed }
            var bytes = Data()
            defer { bytes.resetBytes(in:bytes.indices) }
            if command == "frame\n" {
                do {
                    if source == nil { source = try await WindowFeed.open(pid:pid,id:id,row:row) }
                    guard let feed = source else { throw Failure.invalid }
                    bytes = try await feed.read(since:requested)
                } catch {
                    guard source?.frames.active != false, let after = AssistCapture.streamTarget(pid:pid,id:id),
                          original.isEqual(to:after) else { throw Failure.changed }
                    throw error
                }
                guard let feed = source, let after = AssistCapture.streamTarget(pid:pid,id:id),
                      original.isEqual(to:after), feed.frames.active else { throw Failure.changed }
                row["pixelWidth"] = feed.config.width
                row["pixelHeight"] = feed.config.height
                row["bytes"] = bytes.count
            }
            var header = try JSONSerialization.data(withJSONObject:row,options:.withoutEscapingSlashes)
            guard header.count < 16384 else { throw Failure.invalid }
            header.append(10)
            try FileHandle.standardOutput.write(contentsOf:header)
            if !bytes.isEmpty { try FileHandle.standardOutput.write(contentsOf:bytes) }
        }
        if let feed = source { await feed.stop() }
    }
}

// Keep the last complete surface, never an accumulated queue. An idle
// notification can attest that the prior surface is still current, but
// receiving an old, delayed callback cannot satisfy a newer request.
@available(macOS 14.2,*)
final class WindowFrames:NSObject,SCStreamOutput,SCStreamDelegate {
    private let lock = NSCondition()
    private var image:CVPixelBuffer?
    private var observed:UInt64 = 0
    private var closed = false
    var active:Bool {
        lock.lock()
        defer { lock.unlock() }
        return !closed
    }

    func offer(_ status:SCFrameStatus, at time:UInt64, image buffer:CVPixelBuffer?) {
        lock.lock()
        defer { lock.broadcast(); lock.unlock() }
        guard !closed else { return }
        switch status {
        case .complete,.started:
            guard time >= observed, time != 0 else { image = nil; return }
            image = buffer
            observed = time
        case .idle:
            if time > observed { observed = time }
        default:
            image = nil
            closed = true
        }
    }

    func next(since time:UInt64,until deadline:Date) throws -> CVPixelBuffer? {
        lock.lock()
        defer { lock.unlock() }
        while !closed && (image == nil || observed < time) {
            if !lock.wait(until:deadline) { break }
        }
        guard !closed else { throw AssistStream.Failure.changed }
        return observed >= time ? image : nil
    }

    func stream(_ stream:SCStream,didStopWithError error:Error) {
        offer(.stopped,at:0,image:nil)
    }
    func stream(_ stream:SCStream,didOutputSampleBuffer sample:CMSampleBuffer,of type:SCStreamOutputType) {
        guard type == .screen, !IsSecureEventInputEnabled(), sample.isValid,
              let entries = CMSampleBufferGetSampleAttachmentsArray(sample,createIfNecessary:false) as? [[SCStreamFrameInfo:Any]],
              let info = entries.first, let raw = info[.status] as? Int, let status = SCFrameStatus(rawValue:raw) else {
            offer(.stopped,at:0,image:nil)
            return
        }
        let timestamp = (info[.displayTime] as? NSNumber)?.uint64Value ?? 0
        offer(status,at:timestamp,image:sample.imageBuffer)
    }
}

@available(macOS 14.2,*)
private final class WindowFeed {
    let frames = WindowFrames()
    let config = SCStreamConfiguration()
    private let filter:SCContentFilter
    private let stream:SCStream
    private var watch:DispatchSourceTimer?

    static func open(pid:pid_t,id:CGWindowID,row:[String:Any]) async throws -> WindowFeed {
        let content = try await SCShareableContent.excludingDesktopWindows(true,onScreenWindowsOnly:true)
        guard let window = content.windows.first(where: { $0.windowID == id }),
              window.isOnScreen,window.windowLayer == 0,window.owningApplication?.processID == pid,
              let bundle = row["bundle"] as? String, window.owningApplication?.bundleIdentifier == bundle,
              let x = row["x"] as? CGFloat, let y = row["y"] as? CGFloat,
              let width = row["width"] as? CGFloat, let height = row["height"] as? CGFloat,
              window.frame == CGRect(x:x,y:y,width:width,height:height) else { throw AssistStream.Failure.changed }
        let feed = try WindowFeed(window)
        try await feed.stream.startCapture()
        feed.monitor(pid:pid,id:id,original:row as NSDictionary)
        return feed
    }

    private init(_ window:SCWindow) throws {
        filter = SCContentFilter(desktopIndependentWindow:window)
        let scale = min(CGFloat(filter.pointPixelScale),1152 / max(window.frame.width,window.frame.height))
        guard scale > 0, scale.isFinite else { throw AssistStream.Failure.invalid }
        config.width = max(1,Int((window.frame.width * scale).rounded()))
        config.height = max(1,Int((window.frame.height * scale).rounded()))
        config.scalesToFit = true
        config.ignoreShadowsSingleWindow = true
        config.includeChildWindows = false
        config.showsCursor = false
        config.capturesAudio = false
        config.colorSpaceName = CGColorSpace.sRGB
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.minimumFrameInterval = CMTime(value:1,timescale:20)
        config.queueDepth = 3
        stream = SCStream(filter:filter,configuration:config,delegate:frames)
        try stream.addStreamOutput(frames,type:.screen,sampleHandlerQueue:DispatchQueue(label:"com.kteam.screen"))
    }

    // During an idle voice turn no check may arrive from the desktop.
    // Discard the retained surface and stop at the source on invalidation.
    // The next request will report a change, never rebind to a new target.
    private func monitor(pid:pid_t,id:CGWindowID,original:NSDictionary) {
        let timer = DispatchSource.makeTimerSource(queue:DispatchQueue(label:"com.kteam.screen-check"))
        watch = timer
        timer.schedule(deadline:.now() + .milliseconds(500),repeating:.milliseconds(500),leeway:.milliseconds(40))
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            guard self.frames.active, let row = AssistCapture.streamTarget(pid:pid,id:id),
                  original.isEqual(to:row) else {
                self.frames.offer(.stopped,at:0,image:nil)
                self.watch?.cancel()
                self.stream.stopCapture(completionHandler:nil)
                return
            }
        }
        timer.resume()
    }

    func stop() async {
        watch?.cancel()
        frames.offer(.stopped,at:0,image:nil)
        try? await stream.stopCapture()
    }

    func read(since requested:UInt64) async throws -> Data {
        let buffer:CVPixelBuffer
        if let updated = try frames.next(since:requested,until:Date(timeIntervalSinceNow:0.075)) {
            buffer = updated
        } else {
            // A static window need not send callbacks. Take a fresh sample
            // of this exact filter instead of returning an unverified old image.
            let still = try await SCScreenshotManager.captureSampleBuffer(contentFilter:filter,configuration:config)
            guard still.isValid, let image = still.imageBuffer else { throw AssistStream.Failure.invalid }
            buffer = image
        }
        return try WindowPixels.copy(buffer,width:config.width,height:config.height)
    }
}

enum WindowPixels {
    static func copy(_ image:CVPixelBuffer,width:Int,height:Int) throws -> Data {
        guard (1...1152).contains(width), (1...1152).contains(height),
              CVPixelBufferGetWidth(image) == width, CVPixelBufferGetHeight(image) == height,
              CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_32BGRA,
              CVPixelBufferLockBaseAddress(image,.readOnly) == kCVReturnSuccess else { throw AssistStream.Failure.invalid }
        defer { CVPixelBufferUnlockBaseAddress(image,.readOnly) }
        let stride = CVPixelBufferGetBytesPerRow(image)
        guard let base = CVPixelBufferGetBaseAddress(image), stride >= width*4 else { throw AssistStream.Failure.invalid }
        var packed = Data(count:width*height*4)
        // Ignore IOSurface stride padding. Flatten premultiplied BGRA on
        // white so invisible pixels can never reach OCR or the encoder.
        packed.withUnsafeMutableBytes { (dst:UnsafeMutableRawBufferPointer) in
            for y in 0..<height {
                let row = base.advanced(by:y*stride).assumingMemoryBound(to:UInt8.self)
                for x in 0..<width {
                    let i = x*4, j = (y*width+x)*4
                    let white = 255-Int(row[i+3])
                    dst[j] = UInt8(clamping:Int(row[i])+white)
                    dst[j+1] = UInt8(clamping:Int(row[i+1])+white)
                    dst[j+2] = UInt8(clamping:Int(row[i+2])+white)
                    dst[j+3] = 255
                }
            }
        }
        return packed
    }
}
