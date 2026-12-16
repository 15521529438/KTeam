import AppKit
import ScreenCaptureKit

if CommandLine.arguments.dropFirst().first == "--assist-stream" {
    AssistStream.run(Array(CommandLine.arguments.dropFirst(2)))
}
if CommandLine.arguments.dropFirst().first == "--assist" {
    let result = AssistCapture.run(Array(CommandLine.arguments.dropFirst(2)))
    print(String(data:try JSONSerialization.data(withJSONObject:result),encoding:.utf8)!)
    exit(0)
}

func picture() -> CVPixelBuffer {
    var image:CVPixelBuffer?
    let options = [kCVPixelBufferBytesPerRowAlignmentKey:64] as CFDictionary
    precondition(CVPixelBufferCreate(nil,2,2,kCVPixelFormatType_32BGRA,options,&image) == kCVReturnSuccess)
    return image!
}

let first = picture()
precondition(CVPixelBufferLockBaseAddress(first,[]) == kCVReturnSuccess)
let stride = CVPixelBufferGetBytesPerRow(first)
precondition(stride > 8)
let bytes = CVPixelBufferGetBaseAddress(first)!.assumingMemoryBound(to:UInt8.self)
memset(bytes,42,stride*2)
for (i,byte) in [UInt8(1),2,3,255,8,0,5,128].enumerated() { bytes[i] = byte }
for (i,byte) in [UInt8(37),18,3,0,1,2,3,200].enumerated() { bytes[i+stride] = byte }
CVPixelBufferUnlockBaseAddress(first,[])
let packed = try WindowPixels.copy(first,width:2,height:2)
precondition(Array(packed) == [1,2,3,255,135,127,132,255,255,255,255,255,56,57,58,255])
for width in [1,3,1153] {
    do { _ = try WindowPixels.copy(first,width:width,height:2); fatalError("unexpected width") }
    catch AssistStream.Failure.invalid {}
}

if #available(macOS 14.2,*) {
    let next = picture()
    let frames = WindowFrames()
    func image(since time:UInt64) -> CVPixelBuffer? {
        try! frames.next(since:time,until:.distantPast)
    }
    frames.offer(.idle,at:1,image:nil)
    precondition(image(since:1) == nil)
    frames.offer(.complete,at:4,image:first)
    precondition(image(since:4) === first && image(since:5) == nil)
    frames.offer(.idle,at:5,image:nil)
    precondition(image(since:5) === first)
    frames.offer(.complete,at:7,image:next)
    precondition(image(since:5) === next)
    frames.offer(.complete,at:0,image:first)
    frames.offer(.idle,at:9,image:nil)
    precondition(image(since:9) == nil)
    frames.offer(.complete,at:10,image:first)
    precondition(image(since:10) === first)
    for status in [SCFrameStatus.blank,.suspended,.stopped] {
        let closed = WindowFrames()
        closed.offer(.started,at:14,image:first)
        closed.offer(status,at:15,image:nil)
        closed.offer(.complete,at:16,image:next)
        precondition(!closed.active)
        do { _ = try closed.next(since:10,until:.distantPast); fatalError("unexpected recovery") }
        catch AssistStream.Failure.changed {}
    }
}
print("passed")
