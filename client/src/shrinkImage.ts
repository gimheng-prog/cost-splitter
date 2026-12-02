/**
 * Phone photos are often 3-5 MB. The server stores receipts in the database, which takes up to
 * about 1.4 MB per image, so photos are resized and re-encoded as JPEG in the browser first.
 *
 * Every photo is re-encoded, including small ones. Decoding and re-encoding through a canvas drops
 * all metadata (EXIF, GPS, device model, timestamps), and other trip members can download receipts,
 * so privacy wins over keeping the original bytes. Non-photo types are returned unchanged.
 */
const UPLOAD_LIMIT = 1_400_000;
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ATTEMPTS: [maxSide: number, quality: number][] = [
  [1800, 0.85],
  [1400, 0.75],
  [1000, 0.7],
];

async function loadImage(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if ('createImageBitmap' in window) {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      /* fall back to <img> below */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function shrinkImage(file: File): Promise<File> {
  if (!PHOTO_TYPES.has(file.type)) return file;
  let img: ImageBitmap | HTMLImageElement;
  try {
    img = await loadImage(file);
  } catch {
    throw new Error('This photo could not be read. Please try a different one.');
  }
  const width = img.width;
  const height = img.height;
  for (const [maxSide, quality] of ATTEMPTS) {
    const scale = Math.min(1, maxSide / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) break;
    ctx.fillStyle = '#fff'; // PNG transparency becomes white instead of black
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (blob && blob.size <= UPLOAD_LIMIT) {
      return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
    }
  }
  throw new Error('This photo is too large to upload. Please try a smaller one.');
}
