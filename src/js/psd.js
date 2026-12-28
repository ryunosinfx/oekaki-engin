/**
 * Adobe Photoshop PSD (version 1) writer for 8-bit RGB documents.
 *
 * Each visible or hidden paint/text layer is stored as a raster layer with its
 * own name, opacity, visibility, blend mode and stack position. Text layers are
 * rasterized from their SVG-equivalent model and become regular raster layers
 * in the PSD (editable PSD type-layer metadata is intentionally not emitted).
 *
 * The writer emits PackBits RLE layer channels and a PackBits RLE composite
 * image. A transparent composite adds an alpha channel and uses the negative
 * layer-count convention defined by the PSD specification.
 */

const PSD_SIGNATURE = '8BPS';
const PSD_VERSION = 1;
const PHOTOSHOP_RGB_MODE = 3;
const PHOTOSHOP_5_FLAG = 0x08;
const HIDDEN_LAYER_FLAG = 0x02;

const BLEND_MODE_KEYS = Object.freeze({
  normal: 'norm',
  multiply: 'mul ',
  subtract: 'fsub',
});

/**
 * Growable big-endian byte writer used while assembling a PSD file.
 */
class ByteWriter {
  constructor(initialCapacity = 1024 * 1024) {
    const capacity = Math.max(1024, initialCapacity);
    this.buffer = new Uint8Array(capacity);
    this.view = new DataView(this.buffer.buffer);
    this.offset = 0;
  }

  _ensure(size) {
    if (size <= this.buffer.length) return;
    const nextLength = Math.max(size, Math.ceil(this.buffer.length * 1.5));
    const nextBuffer = new Uint8Array(nextLength);
    nextBuffer.set(this.buffer.subarray(0, this.offset));
    this.buffer = nextBuffer;
    this.view = new DataView(nextBuffer.buffer);
  }

  writeUint8(value) {
    this._ensure(this.offset + 1);
    this.buffer[this.offset++] = value & 0xff;
  }

  writeUint16(value) {
    this._ensure(this.offset + 2);
    this.view.setUint16(this.offset, value & 0xffff, false);
    this.offset += 2;
  }

  writeInt16(value) {
    this.writeUint16(value & 0xffff);
  }

  writeUint32(value) {
    this._ensure(this.offset + 4);
    this.view.setUint32(this.offset, value >>> 0, false);
    this.offset += 4;
  }

  writeInt32(value) {
    this.writeUint32(value >>> 0);
  }

  setUint16(position, value) {
    this.view.setUint16(position, value & 0xffff, false);
  }

  setUint32(position, value) {
    this.view.setUint32(position, value >>> 0, false);
  }

  writeSignature(text) {
    for (let i = 0; i < text.length; i += 1) {
      this.writeUint8(text.charCodeAt(i));
    }
  }

  reserve(count) {
    this._ensure(this.offset + count);
    this.buffer.fill(0, this.offset, this.offset + count);
    this.offset += count;
  }

  /**
   * Return a view of the written bytes. The underlying buffer may have spare
   * capacity; byteLength reflects exactly the PSD file size.
   */
  bytes() {
    return this.buffer.subarray(0, this.offset);
  }
}

/**
 * Append one PackBits-compressed row of an RGBA source.
 * A row occupies `width * 4` bytes; channel pixels are four bytes apart.
 * Every output byte is written directly into the PSD writer.
 */
function appendPackBitsRow(writer, pixels, rowStart, width, offset) {
  const pixelStep = 4;
  const end = rowStart + width * pixelStep;
  let pixelIndex = rowStart + offset;

  while (pixelIndex < end) {
    let run = 1;
    while (
      run < 128
      && pixelIndex + run * pixelStep < end
      && pixels[pixelIndex + run * pixelStep] === pixels[pixelIndex]
    ) {
      run += 1;
    }

    if (run >= 3) {
      writer.writeUint8(257 - run);
      writer.writeUint8(pixels[pixelIndex]);
      pixelIndex += run * pixelStep;
      continue;
    }

    const headerPosition = writer.offset;
    writer.writeUint8(0);
    let count = 0;

    while (pixelIndex < end && count < 128) {
      if (
        pixelIndex + 2 * pixelStep < end
        && pixels[pixelIndex] === pixels[pixelIndex + pixelStep]
        && pixels[pixelIndex] === pixels[pixelIndex + 2 * pixelStep]
      ) {
        break;
      }
      writer.writeUint8(pixels[pixelIndex]);
      pixelIndex += pixelStep;
      count += 1;
    }

    if (count === 0) {
      throw new Error('PSDのRLE圧縮で空のリテラル列が発生しました。');
    }
    writer.buffer[headerPosition] = count - 1;
  }
}

/**
 * Write one packed layer channel: RLE marker, row-length table, packed rows.
 * Returns the channel image-data length, including the 2-byte marker.
 */
function writeLayerChannel(writer, pixels, width, height, offset) {
  const channelStart = writer.offset;
  writer.writeUint16(1); // compression type: PackBits RLE

  const tableStart = writer.offset;
  writer.reserve(height * 2);

  for (let y = 0; y < height; y += 1) {
    const rowStart = writer.offset;
    appendPackBitsRow(writer, pixels, y * width * 4, width, offset);
    writer.setUint16(tableStart + y * 2, writer.offset - rowStart);
  }

  return writer.offset - channelStart;
}

/**
 * Write the flattened composite image using PSD image-data RLE.
 * All channel row-length tables precede all channel row data.
 */
function writeCompositeImage(writer, pixels, width, height, channelOffsets) {
  writer.writeUint16(1); // composite compression: PackBits RLE

  const tableStart = writer.offset;
  writer.reserve(channelOffsets.length * height * 2);

  for (let channelIndex = 0; channelIndex < channelOffsets.length; channelIndex += 1) {
    const offset = channelOffsets[channelIndex];
    for (let y = 0; y < height; y += 1) {
      const rowStart = writer.offset;
      appendPackBitsRow(writer, pixels, y * width * 4, width, offset);
      writer.setUint16(
        tableStart + (channelIndex * height + y) * 2,
        writer.offset - rowStart,
      );
    }
  }
}

/**
 * Write a four-byte-aligned Pascal layer-name fallback (ASCII-only).
 */
function writePascalLayerName(writer, name) {
  const asciiChars = [];
  for (const character of name.slice(0, 255)) {
    const code = character.charCodeAt(0);
    asciiChars.push(code < 128 ? character : '?');
  }

  writer.writeUint8(asciiChars.length);
  for (const character of asciiChars) {
    writer.writeUint8(character.charCodeAt(0));
  }

  let written = 1 + asciiChars.length;
  while (written % 4 !== 0) {
    writer.writeUint8(0);
    written += 1;
  }
}

/**
 * Write the Unicode layer-name additional block (`luni`) so Japanese and
 * other non-ASCII layer names are preserved in Photoshop.
 */
function writeUnicodeLayerName(writer, name) {
  writer.writeSignature('8BIM');
  writer.writeSignature('luni');

  const lengthPosition = writer.offset;
  writer.writeUint32(0);
  const start = writer.offset;

  writer.writeUint32(name.length);
  for (let i = 0; i < name.length; i += 1) {
    writer.writeUint16(name.charCodeAt(i));
  }

  let sectionLength = writer.offset - start;
  while (sectionLength % 4 !== 0) {
    writer.writeUint8(0);
    sectionLength += 1;
  }
  writer.setUint32(lengthPosition, sectionLength);
}

function clampOpacity(opacity) {
  if (typeof opacity !== 'number' || Number.isNaN(opacity)) return 1;
  return Math.max(0, Math.min(1, opacity));
}

function blendModeKey(blendMode) {
  return BLEND_MODE_KEYS[blendMode] ?? BLEND_MODE_KEYS.normal;
}

function hasTransparentPixel(pixels) {
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] !== 255) return true;
  }
  return false;
}

/**
 * @param {{
 *   width: number,
 *   height: number,
 *   layers: Array<{
 *     name?: string,
 *     canvas: HTMLCanvasElement,
 *     visible?: boolean,
 *     opacity?: number,
 *     blendMode?: string
 *   }>,
 *   compositeCanvas: HTMLCanvasElement
 * }} options
 * @returns {Uint8Array}
 */
export function encodePsd(options) {
  const { width, height, layers, compositeCanvas } = options;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error('PSDの幅・高さは正の整数である必要があります。');
  }
  if (!Array.isArray(layers)) {
    throw new Error('PSDのレイヤー一覧が必要です。');
  }
  if (compositeCanvas instanceof HTMLCanvasElement) {
    if (compositeCanvas.width !== width || compositeCanvas.height !== height) {
      throw new Error('PSDの合成canvasサイズが文書サイズと一致しません。');
    }
  }

  const compositeContext = compositeCanvas.getContext('2d');
  if (!compositeContext) {
    throw new Error('PSD合成イメージを読み取るcanvasコンテキストがありません。');
  }
  const compositePixels = compositeContext.getImageData(0, 0, width, height).data;
  const globalAlpha = hasTransparentPixel(compositePixels);

  // PSD layer records are stored from top to bottom, while the studio's layer
  // manager stores layers from bottom to top.
  const stack = layers.slice().reverse();
  const writer = new ByteWriter();

  // File header.
  writer.writeSignature(PSD_SIGNATURE);
  writer.writeUint16(PSD_VERSION);
  writer.reserve(6);
  writer.writeUint16(globalAlpha ? 4 : 3); // R, G, B (+ composite alpha)
  writer.writeUint32(height);
  writer.writeUint32(width);
  writer.writeUint16(8); // bits per channel
  writer.writeUint16(PHOTOSHOP_RGB_MODE);

  // Color mode data (empty for RGB).
  writer.writeUint32(0);

  // Image resources (empty; the flattened composite carries the image).
  writer.writeUint32(0);

  // Layer and mask information section length placeholder.
  const layerMaskLengthPosition = writer.offset;
  writer.writeUint32(0);

  // Layer info section length placeholder.
  const layerInfoLengthPosition = writer.offset;
  writer.writeUint32(0);
  const layerInfoStart = writer.offset;

  // Negative layer count tells Photoshop that the merged image has transparency.
  writer.writeInt16(globalAlpha ? -stack.length : stack.length);

  const channelLengthPositions = [];

  for (let layerIndex = 0; layerIndex < stack.length; layerIndex += 1) {
    const layer = stack[layerIndex];
    const name = String(layer.name ?? '');
    const visible = layer.visible !== false;
    const opacity = clampOpacity(layer.opacity);
    const blendKey = blendModeKey(layer.blendMode);

    // Layer record bounds: every studio layer covers the full native document.
    writer.writeInt32(0);
    writer.writeInt32(0);
    writer.writeInt32(height);
    writer.writeInt32(width);

    // Channel IDs: -1 transparency, 0 red, 1 green, 2 blue.
    writer.writeUint16(4);
    const positions = [];
    for (const channelId of [-1, 0, 1, 2]) {
      writer.writeInt16(channelId);
      const lengthPosition = writer.offset;
      writer.writeUint32(0);
      positions.push(lengthPosition);
    }
    channelLengthPositions.push(positions);

    writer.writeSignature('8BIM');
    writer.writeSignature(blendKey);
    writer.writeUint8(Math.round(opacity * 255));
    writer.writeUint8(0); // clipping
    writer.writeUint8(
      PHOTOSHOP_5_FLAG | (visible ? 0 : HIDDEN_LAYER_FLAG),
    );
    writer.writeUint8(0); // filler

    const extraLengthPosition = writer.offset;
    writer.writeUint32(0);
    const extraStart = writer.offset;

    // Layer mask data (empty) and blending ranges (empty).
    writer.writeUint32(0);
    writer.writeUint32(0);

    writePascalLayerName(writer, name);
    writeUnicodeLayerName(writer, name);

    writer.setUint32(extraLengthPosition, writer.offset - extraStart);
  }

  // Layer channel image data in layer-record order.
  for (let layerIndex = 0; layerIndex < stack.length; layerIndex += 1) {
    const layer = stack[layerIndex];
    const canvas = layer.canvas;
    if (!(canvas instanceof HTMLCanvasElement)) {
      throw new Error('PSDに含めるレイヤーcanvasがありません。');
    }
    if (canvas.width !== width || canvas.height !== height) {
      throw new Error('PSDに含めるレイヤーcanvasサイズが文書サイズと一致しません。');
    }

    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('PSDレイヤーのcanvasコンテキストがありません。');
    }
    const pixels = context.getImageData(0, 0, width, height).data;

    // Channel order matches the layer record: transparency, red, green, blue.
    for (let channelIndex = 0; channelIndex < 4; channelIndex += 1) {
      const rgbaOffset = channelIndex === 0 ? 3 : channelIndex - 1;
      const length = writeLayerChannel(writer, pixels, width, height, rgbaOffset);
      writer.setUint32(channelLengthPositions[layerIndex][channelIndex], length);
    }
  }

  // Layer info section is padded to a four-byte boundary.
  let layerInfoLength = writer.offset - layerInfoStart;
  while (layerInfoLength % 4 !== 0) {
    writer.writeUint8(0);
    layerInfoLength += 1;
  }
  writer.setUint32(layerInfoLengthPosition, layerInfoLength);

  // Global layer mask info (empty).
  writer.writeUint32(0);

  writer.setUint32(
    layerMaskLengthPosition,
    writer.offset - (layerMaskLengthPosition + 4),
  );

  // Flattened composite image data.
  const compositeOffsets = globalAlpha ? [0, 1, 2, 3] : [0, 1, 2];
  writeCompositeImage(writer, compositePixels, width, height, compositeOffsets);

  return writer.bytes();
}

export { BLEND_MODE_KEYS, PSD_SIGNATURE };
