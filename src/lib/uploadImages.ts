import { compressImage, MAX_VERCEL_SAFE_BYTES } from './clientImageCompressor';

export interface BatchUploadResult {
  urls: string[];
  failedCount: number;
  errors: string[];
}

/**
 * Compresses and uploads a single image file to `/api/upload`, validating size
 * against Vercel's 4.5MB serverless body cap and handling non-JSON edge errors.
 */
export async function uploadSingleImage(file: File): Promise<string> {
  const compressed = await compressImage(file);

  if (compressed.size > MAX_VERCEL_SAFE_BYTES) {
    const mb = (compressed.size / (1024 * 1024)).toFixed(1);
    throw new Error(
      `Image is ${mb}MB after optimization (max 4.5MB). Try cropping or selecting a smaller photo.`
    );
  }

  const formData = new FormData();
  formData.append('file', compressed);

  const res = await fetch('/api/upload', {
    method: 'POST',
    body: formData,
  });

  const rawText = await res.text();
  let data: { url?: string; error?: string } = {};
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    // Edge proxy returned plain text or HTML (e.g. HTTP 413 / 504)
  }

  if (!res.ok || !data.url) {
    if (res.status === 413) {
      throw new Error('Image exceeded server 4.5MB upload limit. Try cropping the photo.');
    }
    throw new Error(data.error || `Upload failed (${res.status})`);
  }

  return data.url;
}

/**
 * Compresses and uploads files to `/api/upload` sequentially by default (`concurrency = 1`)
 * to reuse a warm Vercel serverless container, avoid parallel cold starts, and prevent
 * iOS Safari memory spikes while preserving original file order.
 */
export async function uploadImagesConcurrent(
  files: File[],
  onProgress?: (completed: number, total: number) => void,
  concurrency = 1
): Promise<BatchUploadResult> {
  if (!files.length) return { urls: [], failedCount: 0, errors: [] };

  const results: Array<string | null> = new Array(files.length).fill(null);
  const errors: string[] = [];
  let completed = 0;
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < files.length) {
      const idx = nextIndex++;
      const file = files[idx];
      try {
        results[idx] = await uploadSingleImage(file);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Upload failed';
        console.error('Upload error:', err);
        errors.push(`Image ${idx + 1}: ${message}`);
      } finally {
        completed++;
        onProgress?.(completed, files.length);
      }
    }
  }

  const workerCount = Math.max(1, Math.min(concurrency, files.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const urls = results.filter((u): u is string => Boolean(u));
  return {
    urls,
    failedCount: files.length - urls.length,
    errors,
  };
}

/**
 * Serializes upload batches triggered back-to-back (e.g. rapid Crop & Upload
 * clicks followed by Skip All) so order is preserved, loading state stays
 * accurate, and concurrent Vercel requests never stack up.
 */
export function createSerializedUploader() {
  let tail: Promise<void> = Promise.resolve();
  let activeCount = 0;

  return function enqueue<T>(
    task: () => Promise<T>,
    onBusyChange?: (busy: boolean) => void
  ): Promise<T> {
    activeCount++;
    onBusyChange?.(true);

    const run = tail.then(task, task);
    const settle = () => {
      activeCount--;
      if (activeCount === 0) {
        onBusyChange?.(false);
      }
    };
    tail = run.then(settle, settle);
    return run;
  };
}
