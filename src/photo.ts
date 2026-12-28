/** Shrinks a photo so it sends quickly, which also strips hidden data such as where it was taken. Returns base64 JPEG. */
export async function shrinkPhoto(source: ImageBitmapSource): Promise<string> {
  const image = await createImageBitmap(source, { imageOrientation: 'from-image' });
  const canvas = document.createElement('canvas');
  for (const [longest, quality] of [[1280, 0.75], [1280, 0.55], [960, 0.5], [640, 0.45]]) {
    const scale = Math.min(1, longest / Math.max(image.width, image.height));
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
    const base64 = canvas.toDataURL('image/jpeg', quality).split(',')[1];
    if (base64.length < 350_000) return base64;
  }
  throw new Error('photo too large');
}
export const photoSrc = (base64: string) => 'data:image/jpeg;base64,' + base64;
