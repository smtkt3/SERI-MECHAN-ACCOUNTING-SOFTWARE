'use client';
import { playFeedback } from '@/shared/sound-feedback';
import { useEffect, useRef, useState } from 'react';
import type { ReceiptMailFile } from '@erp/contracts';
import { Download } from 'lucide-react';

function bytes(file: ReceiptMailFile) {
  return Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0));
}
function download(file: ReceiptMailFile) {
  const href = URL.createObjectURL(new Blob([bytes(file)], { type: 'application/pdf' }));
  const a = document.createElement('a');
  a.href = href;
  a.download = file.name;
  a.click();
  playFeedback('exported');
  setTimeout(() => {
    URL.revokeObjectURL(href);
  }, 30000);
}
function Page({
  file,
  page,
  onCount,
}: {
  file: ReceiptMailFile;
  page: number;
  onCount: (n: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, set] = useState('Opening PDF…');
  useEffect(() => {
    const lifetime = new AbortController();
    const disposed = () => lifetime.signal.aborted;
    let clean: (() => void) | undefined;
    async function render() {
      const { getDocument, PDFWorker } = await import('pdfjs-dist');
      if (disposed()) return;
      const port = new Worker(new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url), {
        type: 'module',
      });
      const worker = PDFWorker.create({ port });
      const task = getDocument({ data: bytes(file), worker, useWasm: false });
      clean = () => {
        void task
          .destroy()
          .finally(() => {
            worker.destroy();
            port.terminate();
          })
          .catch(() => undefined);
      };
      const pdf = await task.promise;
      if (disposed()) return;
      onCount(pdf.numPages);
      const sheet = await pdf.getPage(page);
      const el = canvas.current;
      if (disposed() || !el) return;
      const viewport = sheet.getViewport({ scale: 2 });
      el.width = viewport.width;
      el.height = viewport.height;
      await sheet.render({ canvas: el, viewport }).promise;
      if (!disposed()) set('');
    }
    void render().catch(() => {
      if (!disposed()) set('Preview unavailable. Download the PDF to review it.');
    });
    return () => {
      lifetime.abort();
      clean?.();
    };
  }, [file, page, onCount]);
  return (
    <>
      {status && <small role="status">{status}</small>}
      <canvas ref={canvas} hidden={!!status} aria-label={file.name + ' page ' + String(page)} />
    </>
  );
}
export function ReceiptFiles({ files }: { files: ReceiptMailFile[] }) {
  const [index, select] = useState(0);
  const [page, go] = useState(1);
  const [count, setCount] = useState(1);
  const file = files[index];
  if (!file) return null;
  return (
    <div className="mc-pdfs">
      <div className="mc-row">
        {files.map((f, i) => (
          <button
            key={f.name}
            type="button"
            aria-pressed={i === index}
            onClick={() => {
              if (i !== index) {
                select(i);
                go(1);
                setCount(1);
              }
            }}
          >
            {f.name}
          </button>
        ))}
      </div>
      <Page key={String(index) + '-' + String(page)} file={file} page={page} onCount={setCount} />
      <div className="mc-row">
        {count > 1 && (
          <>
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => {
                go(page - 1);
              }}
            >
              Previous
            </button>
            <small>
              Page {page} of {count}
            </small>
            <button
              type="button"
              disabled={page >= count}
              onClick={() => {
                go(page + 1);
              }}
            >
              Next
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => {
            download(file);
          }}
        >
          <Download size={14} /> Download PDF
        </button>
      </div>
    </div>
  );
}
