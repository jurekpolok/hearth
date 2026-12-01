let pdfjsPromise;
const docs = new Map();

function load() {
  pdfjsPromise ??= import('/vendor/pdf.min.mjs').then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.mjs';
    return pdfjs;
  });
  return pdfjsPromise;
}

export async function renderPdfPage(canvas, url, pageNumber) {
  const pdfjs = await load();
  let doc = docs.get(url);
  if (!doc) {
    doc = await pdfjs.getDocument({ url }).promise;
    docs.set(url, doc);
  }
  const page = await doc.getPage(Math.min(pageNumber, doc.numPages));
  const base = page.getViewport({ scale: 1 });
  const fit = Math.min(window.innerWidth / base.width, window.innerHeight / base.height);
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  const viewport = page.getViewport({ scale: fit * pixelRatio });
  const context = canvas.getContext('2d', { alpha: false });
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  canvas.style.width = `${Math.floor(base.width * fit)}px`;
  canvas.style.height = `${Math.floor(base.height * fit)}px`;
  await page.render({ canvasContext: context, viewport }).promise;
  return { page: page.pageNumber, pages: doc.numPages };
}
