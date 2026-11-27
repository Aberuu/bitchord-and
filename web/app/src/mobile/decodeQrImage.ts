import jsQR from 'jsqr';

interface BarcodeDetectionResult {
  rawValue?: string;
}

interface BarcodeDetectorInstance {
  detect(source: ImageBitmapSource): Promise<BarcodeDetectionResult[]>;
}

interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): BarcodeDetectorInstance;
}

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode the selected image file.'));
    img.src = url;
  });
}

/**
 * Decodes a QR code from a user-selected photo or screenshot offline using native BarcodeDetector when available,
 * falling back to an offscreen canvas + jsQR scan.
 */
export async function decodeQrFromImageFile(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(objectUrl);

    const detectorCtor = (
      globalThis as unknown as { BarcodeDetector?: BarcodeDetectorConstructor }
    ).BarcodeDetector;
    if (typeof detectorCtor === 'function') {
      try {
        const detector = new detectorCtor({ formats: ['qr_code'] });
        const detected = await detector.detect(img);
        const match = detected.find((entry) => typeof entry.rawValue === 'string' && entry.rawValue.trim());
        if (match?.rawValue) {
          return match.rawValue.trim();
        }
      } catch {
        // Fall through to canvas + jsQR when WebView BarcodeDetector rejects this image source.
      }
    }

    const srcWidth = img.naturalWidth || img.width;
    const srcHeight = img.naturalHeight || img.height;
    if (srcWidth <= 0 || srcHeight <= 0) {
      throw new Error('Selected image appears empty or corrupted.');
    }

    const maxSide = 1400;
    const scale = Math.min(1, maxSide / Math.max(srcWidth, srcHeight));
    const width = Math.max(1, Math.round(srcWidth * scale));
    const height = Math.max(1, Math.round(srcHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Image decoding canvas is unavailable on this device.');
    }
    ctx.drawImage(img, 0, 0, width, height);
    const frame = ctx.getImageData(0, 0, width, height);
    const decoded = jsQR(frame.data, width, height, { inversionAttempts: 'attemptBoth' });
    if (decoded?.data?.trim()) {
      return decoded.data.trim();
    }
    throw new Error(
      'No QR code found in this image. Ensure the Desktop QR code is clear or enter the code manually.',
    );
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
