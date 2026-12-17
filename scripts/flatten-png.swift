// Re-encode a PNG with no alpha channel.
//
// App Store Connect rejects an app icon that carries an alpha channel, and the
// SVG renderer always emits one even when every pixel is opaque. This redraws
// the image into an opaque RGB bitmap and writes it back out.
//
// Usage: swift flatten-png.swift <in.png> <out.png> [size]

import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let args = CommandLine.arguments
guard args.count >= 3 else {
    FileHandle.standardError.write("usage: flatten-png.swift <in.png> <out.png> [size]\n".data(using: .utf8)!)
    exit(2)
}
let inURL = URL(fileURLWithPath: args[1])
let outURL = URL(fileURLWithPath: args[2])

guard let src = CGImageSourceCreateWithURL(inURL as CFURL, nil),
      let image = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
    FileHandle.standardError.write("cannot read \(inURL.path)\n".data(using: .utf8)!)
    exit(1)
}

let size = args.count >= 4 ? Int(args[3]) ?? image.width : image.width

guard let ctx = CGContext(
    data: nil,
    width: size,
    height: size,
    bitsPerComponent: 8,
    bytesPerRow: 0,
    space: CGColorSpace(name: CGColorSpace.sRGB)!,
    // noneSkipLast: three colour channels, the fourth byte ignored — an opaque
    // image with no alpha channel recorded in the file.
    bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
) else {
    FileHandle.standardError.write("cannot create bitmap context\n".data(using: .utf8)!)
    exit(1)
}

ctx.interpolationQuality = .high
ctx.draw(image, in: CGRect(x: 0, y: 0, width: size, height: size))

guard let out = ctx.makeImage(),
      let dest = CGImageDestinationCreateWithURL(outURL as CFURL, UTType.png.identifier as CFString, 1, nil) else {
    FileHandle.standardError.write("cannot encode \(outURL.path)\n".data(using: .utf8)!)
    exit(1)
}
CGImageDestinationAddImage(dest, out, nil)
guard CGImageDestinationFinalize(dest) else {
    FileHandle.standardError.write("cannot write \(outURL.path)\n".data(using: .utf8)!)
    exit(1)
}
print("wrote \(outURL.path) (\(size)x\(size), no alpha)")
