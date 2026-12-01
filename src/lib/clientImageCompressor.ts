/**
 * Client-Side Image Compressor & Canvas Exporter
 *
 * Uses createImageBitmap / HTML5 Canvas to downscale and encode photos
 * as universal JPEG (supported natively on iOS WebKit and desktop browsers),
 * staying well under Vercel's 4.5MB serverless body limit.
 */

export const TARGET_COMPRESSED_BYTES = 1.5 * 1024 * 1024;
export const MAX_VERCEL_SAFE_BYTES = 4 * 1024 * 1024;

export interface CompressionOptions {
  maxDimension?: number;   // Default: 2048px (crisp 2K HD)
  quality?: number;        // Default: 0.85
  outputFormat?: 'image/jpeg' | 'image/webp';
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  format: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), format, quality);
  });
}

function buildOutputFileName(originalName: string, mimeType: string): string {
  const baseName = (originalName || 'upload').replace(/\.[^/.]+$/, '');
  const ext = mimeType === 'image/webp' ? '.webp' : '.jpg';
  return `${baseName}${ext}`;
}

/**
 * Encodes an HTMLCanvasElement to a File, stepping down quality if needed to
 * fit comfortably under Vercel's payload limit. Falls back to JPEG if the browser
 * (e.g. iOS WebKit) silently ignores image/webp and falls back to PNG.
 */
export async function exportCanvasToFile(
  canvas: HTMLCanvasElement,
  originalName: string,
  options: {
    outputFormat?: 'image/jpeg' | 'image/webp';
    initialQuality?: number;
    targetMaxBytes?: number;
  } = {}
): Promise<File | null> {
  let format: 'image/jpeg' | 'image/webp' = options.outputFormat ?? 'image/jpeg';
  let quality = options.initialQuality ?? 0.85;
  const targetMaxBytes = options.targetMaxBytes ?? TARGET_COMPRESSED_BYTES;

  let blob = await canvasToBlob(canvas, format, quality);

  // iOS Safari/WebKit returns uncompressed image/png when asked for unsupported image/webp
  if (blob && format === 'image/webp' && blob.type !== 'image/webp') {
    format = 'image/jpeg';
    blob = await canvasToBlob(canvas, format, quality);
  }

  // Adaptive quality step-down to keep Vercel Fast Data Transfer low & prevent 413
  while (blob && blob.size > targetMaxBytes && quality > 0.55) {
    quality = +(quality - 0.1).toFixed(2);
    const nextBlob = await canvasToBlob(canvas, format, quality);
    if (!nextBlob) break;
    blob = nextBlob;
  }

  // Last-resort downscale if a dense high-res image still exceeds safe upload ceiling
  if (blob && blob.size > MAX_VERCEL_SAFE_BYTES && canvas.width > 640 && canvas.height > 640) {
    const scaledCanvas = document.createElement('canvas');
    scaledCanvas.width = Math.round(canvas.width * 0.72);
    scaledCanvas.height = Math.round(canvas.height * 0.72);
    try {
      const scaledCtx = scaledCanvas.getContext('2d', { alpha: format === 'image/webp' });
      if (scaledCtx) {
        scaledCtx.imageSmoothingEnabled = true;
        scaledCtx.imageSmoothingQuality = 'high';
        if (format === 'image/jpeg') {
          scaledCtx.fillStyle = '#ffffff';
          scaledCtx.fillRect(0, 0, scaledCanvas.width, scaledCanvas.height);
        }
        scaledCtx.drawImage(canvas, 0, 0, scaledCanvas.width, scaledCanvas.height);
        const smallerBlob = await canvasToBlob(scaledCanvas, format, 0.75);
        if (smallerBlob && smallerBlob.size < blob.size) {
          blob = smallerBlob;
        }
      }
    } finally {
      scaledCanvas.width = 0;
      scaledCanvas.height = 0;
    }
  }

  if (!blob) return null;

  const actualType = blob.type || format;
  return new File([blob], buildOutputFileName(originalName, actualType), {
    type: actualType,
    lastModified: Date.now(),
  });
}

async function renderSourceToFile(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  originalFile: File,
  options: Required<CompressionOptions>
): Promise<{ file: File } | null> {
  if (!srcWidth || !srcHeight) return null;

  const { maxDimension, quality, outputFormat } = options;
  let width = srcWidth;
  let height = srcHeight;

  if (width > maxDimension || height > maxDimension) {
    if (width > height) {
      height = Math.round((height * maxDimension) / width);
      width = maxDimension;
    } else {
      width = Math.round((width * maxDimension) / height);
      height = maxDimension;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  try {
    const ctx = canvas.getContext('2d', { alpha: outputFormat === 'image/webp' });
    if (!ctx) return null;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (outputFormat === 'image/jpeg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
    }

    ctx.drawImage(source, 0, 0, width, height);
    const compressed = await exportCanvasToFile(canvas, originalFile.name, {
      outputFormat,
      initialQuality: quality,
    });
    if (!compressed) return null;

    const chosen =
      compressed.size < originalFile.size ||
      (originalFile.type !== compressed.type && compressed.size <= MAX_VERCEL_SAFE_BYTES)
        ? compressed
        : originalFile;
    return { file: chosen };
  } finally {
    // Release GPU/RAM backing store immediately (critical for iOS Safari batch uploads)
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Compresses an image File in the browser.
 * Defaults to universal JPEG so iPhone Safari/Chrome never hit WebP->PNG bloat.
 */
export async function compressImage(
  file: File,
  options: CompressionOptions = {}
): Promise<File> {
  // Recognize valid images by MIME or common file extensions (crucial for iOS Camera Roll)
  const isImg = Boolean(
    file && (file.type?.startsWith('image/') || /\.(jpe?g|png|webp|avif|heic|heif)$/i.test(file.name || ''))
  );
  if (typeof window === 'undefined' || !isImg) {
    return file;
  }

  const resolved: Required<CompressionOptions> = {
    maxDimension: options.maxDimension ?? 2048,
    quality: options.quality ?? 0.85,
    outputFormat: options.outputFormat ?? 'image/jpeg',
  };

  // Skip redundant re-encoding when the file is already a small web-ready image
  if (
    (file.type === resolved.outputFormat || file.type === 'image/webp') &&
    file.size <= 800 * 1024
  ) {
    return file;
  }

  // 1. Fast path: createImageBitmap (hardware accelerated)
  if ('createImageBitmap' in window) {
    try {
      const bitmap = await createImageBitmap(file);
      try {
        const result = await renderSourceToFile(
          bitmap,
          bitmap.width,
          bitmap.height,
          file,
          resolved
        );
        if (result) return result.file;
      } finally {
        bitmap.close(); // Free GPU memory immediately
      }
    } catch (err) {
      console.warn('[clientImageCompressor] Falling back to standard Image loader:', err);
    }
  }

  // 2. Fallback path: HTMLImageElement
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();

    img.onload = async () => {
      URL.revokeObjectURL(objectUrl);
      try {
        const result = await renderSourceToFile(img, img.width, img.height, file, resolved);
        resolve(result ? result.file : file);
      } catch {
        resolve(file);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };

    img.src = objectUrl;
  });
}
