ObjC.import("AppKit")
ObjC.import("CoreImage")

const UTF8 = 4
const PNG_FILE = 4
const NO_SMOOTHING = 1
const COPY_OVER = 2
const COLOR_THE_INK = 5
const MEDIUM_SCALE = 2
const WEIGHTS = { regular: 0, medium: 0.23, semibold: 0.3 }
const ALIGNMENTS = { left: 0, center: 0.5, right: 1 }

const [description, out] = ObjC.deepUnwrap($.NSProcessInfo.processInfo.arguments).slice(-2)
paintPage(
  JSON.parse($.NSString.stringWithContentsOfFileEncodingError(description, UTF8, null).js),
  out
)

function paintPage(page, file) {
  const picture = pictureOf(page.width, page.height, page.scale)
  paintOn(picture, () => {
    paintSvg(page)
    page.pixels.forEach((item) => paintPixels(item, page))
    page.blurred.forEach((item) => paintBlurred(item, page))
    page.symbols.forEach((item) => paintSymbol(item, page))
    page.texts.forEach((item) => paintText(item, page))
  })
  const png = picture.representationUsingTypeProperties(PNG_FILE, $.NSDictionary.dictionary)
  png.writeToFileAtomically(file, true)
}

function send(object, message) {
  return object[message]
}

function pictureOf(width, height, scale) {
  const [w, h] = [Math.round(width * scale), Math.round(height * scale)]
  const empty =
    $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
      null,
      w,
      h,
      8,
      4,
      true,
      false,
      $.NSCalibratedRGBColorSpace,
      0,
      0
    )
  const picture = empty.bitmapImageRepByRetaggingWithColorSpace($.NSColorSpace.sRGBColorSpace)
  picture.size = $.NSMakeSize(width, height)
  return picture
}

function paintOn(picture, paint) {
  send($.NSGraphicsContext, "saveGraphicsState")
  $.NSGraphicsContext.setCurrentContext(
    $.NSGraphicsContext.graphicsContextWithBitmapImageRep(picture)
  )
  paint()
  send($.NSGraphicsContext.currentContext, "flushGraphics")
  send($.NSGraphicsContext, "restoreGraphicsState")
}

function paintSvg({ svg, width, height }) {
  const image = $.NSImage.alloc.initWithData($(svg).dataUsingEncoding(UTF8))
  image.drawInRect($.NSMakeRect(0, 0, width, height))
}

function paintPixels({ file, x, y, w, h, zoom }, page) {
  const image = $.NSBitmapImageRep.imageRepWithContentsOfFile(file)
  const [wide, high] = [w * zoom, h * zoom]
  $.NSGraphicsContext.currentContext.imageInterpolation = NO_SMOOTHING
  image.drawInRect($.NSMakeRect(x, page.height - y - high, wide, high))
}

function paintBlurred({ file, x, y, w, h, by }, page) {
  const sharp = $.CIImage.imageWithContentsOfURL($.NSURL.fileURLWithPath(file))
  const endless = send(sharp, "imageByClampingToExtent")
  const soft = endless.imageByApplyingGaussianBlurWithSigma(by).imageByCroppingToRect(sharp.extent)
  $.NSCIImageRep.imageRepWithCIImage(soft).drawInRect($.NSMakeRect(x, page.height - y - h, w, h))
}

function paintSymbol({ name, x, y, size, weight, ink }, page) {
  const known = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription(name, $())
  if (known.isNil()) throw new Error(`macOS has no symbol ${name}`)

  const look = $.NSImageSymbolConfiguration.configurationWithPointSizeWeightScale(
    size,
    WEIGHTS[weight],
    MEDIUM_SCALE
  )
  const image = known.imageWithSymbolConfiguration(look)
  const box = image.alignmentRect
  const place = [
    x - box.origin.x - box.size.width / 2,
    page.height - y - box.origin.y - box.size.height / 2
  ]
  const [left, bottom] = page.scale === 1 ? place.map(Math.round) : place
  const { width, height } = image.size
  const inked = pictureOf(Math.ceil(width), Math.ceil(height), page.scale)
  paintOn(inked, () => {
    image.drawInRect($.NSMakeRect(0, 0, width, height))
    send(colorOf(ink), "set")
    $.NSRectFillUsingOperation($.NSMakeRect(0, 0, width + 1, height + 1), COLOR_THE_INK)
  })
  inked.drawInRectFromRectOperationFractionRespectFlippedHints(
    $.NSMakeRect(left, bottom, Math.ceil(width), Math.ceil(height)),
    $.NSZeroRect,
    COPY_OVER,
    1,
    false,
    $()
  )
}

function paintText({ text, x, y, size, weight, ink, align }, page) {
  const font = $.NSFont.systemFontOfSizeWeight(size, WEIGHTS[weight])
  const look = $.NSMutableDictionary.alloc.init
  look.setObjectForKey(font, $("NSFont"))
  look.setObjectForKey(colorOf(ink), $("NSColor"))
  const left = x - $(text).sizeWithAttributes(look).width * ALIGNMENTS[align]
  $(text).drawAtPointWithAttributes($.NSMakePoint(left, page.height - y + font.descender), look)
}

function colorOf(hex) {
  const [red, green, blue] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  return $.NSColor.colorWithSRGBRedGreenBlueAlpha(red, green, blue, 1)
}
