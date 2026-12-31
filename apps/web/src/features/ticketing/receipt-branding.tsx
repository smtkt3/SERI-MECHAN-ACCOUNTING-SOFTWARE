'use client';

import { useState } from 'react';
import { Button } from '@erp/ui/button';

const labels = {
  compactLogo: 'Compact sidebar logo',
  logo: 'Company logo',
  stamp: 'Company stamp',
  signature: 'Signature',
} as const;
type Mark = keyof typeof labels;
export type ReceiptMarks = Partial<Record<Mark, string>>;

async function readMark(file: File, key: Mark) {
  if (file.size > 2 * 1024 * 1024 || !['image/png', 'image/jpeg'].includes(file.type))
    throw new Error('Unsupported image');
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Invalid image'));
    };
    reader.onerror = () => {
      reject(new Error('Read failed'));
    };
    reader.readAsDataURL(file);
  });
  if (!/^data:image\/(?:png;base64,iVBORw0KGgo|jpeg;base64,\/9j\/)/.test(data))
    throw new Error('Unexpected file');
  const image = new Image();
  image.src = data;
  await image.decode();
  if (image.naturalWidth > 4096 || image.naturalHeight > 4096) throw new Error('Image too large');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas unavailable');
  let scale = Math.min(
    1,
    (key === 'stamp' ? 300 : 600) / image.naturalWidth,
    300 / image.naturalHeight,
  );
  for (let i = 0; i < 7; i++) {
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const { width: w, height: h } = canvas;
    const pixels = ctx.getImageData(0, 0, w, h);
    let left = w,
      top = h,
      right = -1,
      bottom = -1;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        if ((pixels.data[(y * w + x) * 4 + 3] ?? 0) < 10) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    if (right < left) throw new Error('Blank image');
    canvas.width = right - left + 1;
    canvas.height = bottom - top + 1;
    ctx.putImageData(pixels, -left, -top);
    const result = canvas.toDataURL('image/png');
    if (result.length <= (key === 'compactLogo' ? 12000 : 120000)) return result;
    scale *= 0.72;
  }
  throw new Error('Image too large');
}

export function ReceiptBranding({
  marks,
  change,
  progress,
}: {
  progress: (busy: boolean) => void;
  marks: ReceiptMarks;
  change: (value: ReceiptMarks) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function choose(key: Mark, file: File) {
    setBusy(true);
    progress(true);
    setError(false);
    try {
      const data = await readMark(file, key);
      change({ [key]: data });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
      progress(false);
    }
  }
  return (
    <div>
      <div>PNG or JPG · Up to 2 MB each · Transparent edges are trimmed.</div>
      <div className="brand-assets">
        {(Object.keys(labels) as Mark[]).map((key) => (
          <div key={key}>
            <label>
              {labels[key]}
              <input
                type="file"
                disabled={busy}
                accept="image/png,image/jpeg"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) void choose(key, file);
                }}
              />
            </label>
            {marks[key] && (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  change({ [key]: undefined });
                }}
              >
                Remove {labels[key].toLowerCase()}
              </Button>
            )}
          </div>
        ))}
      </div>
      {error && <span role="alert">Could not load that image. Check the format and size.</span>}
    </div>
  );
}
