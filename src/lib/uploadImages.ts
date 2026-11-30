import { compressImage } from './clientImageCompressor';

export interface BatchUploadResult {
  urls: string[];
  failedCount: number;
  errors: string[];
}

/**
 * Compresses and uploads files to `/api/upload` with bounded concurrency
 * (up to 3 simultaneous uploads) while preserving the original file order.
 */
export async function uploadImagesConcurrent(
  files: File[],
  onProgress?: (completed: number, total: number) => void,
  concurrency = 3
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
        const compressed = await compressImage(file);
        const formData = new FormData();
        formData.append('file', compressed);

        const res = await fetch('/api/upload', {
          method: 'POST',
          body: formData,
        });
        const data = await res.json();
        if (res.ok && data.url) {
          results[idx] = data.url;
        } else {
          errors.push(`Image ${idx + 1} failed: ${data.error || 'Upload rejected'}`);
        }
      } catch (err) {
        console.error('Upload error:', err);
        errors.push(`Image ${idx + 1} upload failed`);
      } finally {
        completed++;
        onProgress?.(completed, files.length);
      }
    }
  }

  const workerCount = Math.min(concurrency, files.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  const urls = results.filter((u): u is string => Boolean(u));
  return {
    urls,
    failedCount: files.length - urls.length,
    errors,
  };
}
