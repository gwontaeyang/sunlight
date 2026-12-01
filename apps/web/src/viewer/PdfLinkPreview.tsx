// A preview reads the same PDF destination as the mention index. It never follows the link or moves reader focus.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { LatexView } from '../markdown/latex';
import { captureTransform } from './AreaCapture';
import { placeFloatingCard } from './FloatingCard';
import { isInternalLink } from './links';
import type { ReferenceTarget } from './referenceIndex';

type Lookup = (page: number, annotationId: string) => Promise<ReferenceTarget | null>;
type Destination = Extract<ReferenceTarget, { kind: 'pdf' }>['destination'];
const KIND_NAME = { equation: '수식', figure: '그림', reference: '참고문헌' } as const;

function title(target: ReferenceTarget): string {
  switch (target.kind) {
    case 'equation': return target.equation.number ? `수식 (${target.equation.number})` : '수식';
    case 'figure': return ['그림', target.figure.number].filter(Boolean).join(' ');
    case 'reference': return '참고문헌 ' + (target.reference.label ?? target.reference.ordinal);
    case 'pdf': return KIND_NAME[target.type] + ' · PDF 목적지';
  }
}

/** FitR supplies a real PDF rectangle to render. Without it show the page and mark just the known point. */
function DestinationPage({ pdf, dest }: { pdf: PDFDocumentProxy; dest: Destination }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  useEffect(() => {
    let current = true;
    let task: RenderTask | undefined;
    setState('loading');
    void (async () => {
      const page = await pdf.getPage(dest.page);
      if (!current || !canvas.current) return;
      const base = page.getViewport({ scale: 1 });
      if (![base.width, base.height].every(n => Number.isFinite(n) && n > 0)) throw new Error('Invalid page size');
      const crop = dest.rect;
      const width = base.width * (crop?.w ?? 1);
      const height = base.height * (crop?.h ?? 1);
      const scale = Math.min(2, 480 / width, 360 / height);
      const viewport = page.getViewport({ scale });
      canvas.current.width = Math.max(1, Math.ceil(width * scale));
      canvas.current.height = Math.max(1, Math.ceil(height * scale));
      canvas.current.style.width = Math.ceil(canvas.current.width / 2) + 'px';
      task = page.render({ canvas: canvas.current, viewport, transform: crop ? captureTransform(page, crop, scale) : undefined });
      await task.promise;
      if (current) setState('ready');
    })().catch(() => { if (current) setState('failed'); });
    return () => { current = false; task?.cancel(); };
  }, [pdf, dest]);
  return (
    <figure className="mt-1" data-testid="rd-link-preview-page" data-state={state}>
      <figcaption className="text-sl-label text-sl-muted">{dest.page}쪽 · {state === 'failed' ? '쪽 미리보기를 불러오지 못했습니다.' : dest.rect ? 'PDF 링크가 지정한 영역' : 'PDF 목적지 쪽 미리보기'}</figcaption>
      <div hidden={state !== 'ready'} className="relative mx-auto w-fit max-w-full">
        <canvas ref={canvas} className="block h-auto max-w-full" aria-label={`PDF ${dest.page}쪽 ${dest.rect ? '지정 영역' : '축소 이미지'}`} role="img" />
        {!dest.rect && dest.x !== null && dest.y !== null && <span aria-hidden="true" className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white bg-sl-accent shadow" style={{ left: `${dest.x * 100}%`, top: `${dest.y * 100}%` }} />}
      </div>
    </figure>
  );
}

function PreviewContent({ target, pdf }: { target: ReferenceTarget; pdf: PDFDocumentProxy }) {
  switch (target.kind) {
    case 'equation': {
      const eq = target.equation;
      return <>
        <LatexView latex={eq.latex} katexOk={eq.katexOk} />
        {eq.contextBefore && <p><span className="text-sl-muted">식 앞 원문 · </span>{eq.contextBefore}</p>}
        {eq.contextAfter && <p><span className="text-sl-muted">식 뒤 원문 · </span>{eq.contextAfter}</p>}
        {!eq.contextBefore && !eq.contextAfter && <p className="text-sl-label text-sl-muted">색인에 식 주변 설명이 없습니다.</p>}
      </>;
    }
    case 'figure': return <>
      {target.figure.caption && <p>{target.figure.caption}</p>}
      <DestinationPage pdf={pdf} dest={target.destination} />
    </>;
    case 'reference': {
      const ref = target.reference;
      return <p>{ref.rawText || [ref.title, ref.authors.join(', '), ref.year].filter(Boolean).join(' · ') || '색인에 서지 정보가 없습니다.'}</p>;
    }
    case 'pdf': return <DestinationPage pdf={pdf} dest={target.destination} />;
  }
}

function sourceLink(el: EventTarget | null): HTMLAnchorElement | null {
  const a = el instanceof Element ? el.closest<HTMLAnchorElement>('.annotationLayer .linkAnnotation[data-annotation-id] a[href]') : null;
  return a && isInternalLink(a) ? a : null;
}

export function PdfLinkPreview({ frame, pdfDocument, lookup }: { frame: HTMLElement | null; pdfDocument: PDFDocumentProxy; lookup: Lookup }) {
  const id = useId();
  const tip = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<HTMLAnchorElement | null>(null);
  const [result, setResult] = useState<{ anchor: HTMLAnchorElement; target: ReferenceTarget; lookup: Lookup } | null>(null);
  const active = anchor && result?.anchor === anchor && result.lookup === lookup ? result : null;

  useEffect(() => {
    if (!frame) return;
    let hovered: HTMLAnchorElement | null = null;
    let focused = frame.contains(document.activeElement) ? sourceLink(document.activeElement) : null;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;
    setAnchor(focused);
    const overTip = (node: EventTarget | null) => node instanceof Node && !!tip.current?.contains(node);
    const over = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const link = sourceLink(e.target);
      if (!link && !overTip(e.target)) return;
      clearTimeout(closeTimer);
      if (link) { hovered = link; setAnchor(link); }
    };
    const out = (e: PointerEvent) => {
      if ((!sourceLink(e.target) && !overTip(e.target)) || overTip(e.relatedTarget) || sourceLink(e.relatedTarget)) return;
      // Allow the pointer to cross the small gap from the source into a scrollable preview.
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => { hovered = null; setAnchor(focused); }, 180);
    };
    const focusIn = (e: FocusEvent) => { focused = sourceLink(e.target); setAnchor(focused ?? hovered); };
    const focusOut = (e: FocusEvent) => { focused = sourceLink(e.relatedTarget); setAnchor(focused ?? hovered); };
    const dismiss = () => { clearTimeout(closeTimer); hovered = focused = null; setAnchor(null); };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (hovered || focused)) {
        if (tip.current) { e.preventDefault(); e.stopPropagation(); }
        dismiss();
      }
    };
    const click = (e: MouseEvent) => { if (!overTip(e.target)) dismiss(); };
    frame.addEventListener('pointerover', over);
    frame.addEventListener('pointerout', out);
    frame.addEventListener('focusin', focusIn);
    frame.addEventListener('focusout', focusOut);
    frame.addEventListener('click', click, true);
    document.addEventListener('keydown', escape, true);
    return () => {
      clearTimeout(closeTimer);
      frame.removeEventListener('pointerover', over);
      frame.removeEventListener('pointerout', out);
      frame.removeEventListener('focusin', focusIn);
      frame.removeEventListener('focusout', focusOut);
      frame.removeEventListener('click', click, true);
      document.removeEventListener('keydown', escape, true);
    };
  }, [frame]);

  useEffect(() => {
    const page = Number(anchor?.closest<HTMLElement>('.page[data-page-number]')?.dataset.pageNumber);
    const annotationId = anchor?.closest<HTMLElement>('[data-annotation-id]')?.dataset.annotationId;
    if (!anchor || !frame?.contains(anchor) || !Number.isSafeInteger(page) || page < 1 || !annotationId) return;
    let current = true;
    void lookup(page, annotationId).then(target => {
      if (current && target && frame.contains(anchor)) setResult({ anchor, target, lookup });
    }).catch(() => { /* Keep the PDF link usable when the annotation cannot be read. */ });
    return () => { current = false; setResult(null); };
  }, [anchor, lookup, frame]);

  useLayoutEffect(() => {
    const node = tip.current;
    if (!node || !active || !frame) return;
    const link = active.anchor;
    const adjust = () => {
      if (!frame.contains(link)) { setAnchor(null); return; }
      const r = link.getBoundingClientRect();
      const f = frame.getBoundingClientRect();
      const sel = { left: r.left - f.left, right: r.right - f.left, top: r.top - f.top, bottom: r.bottom - f.top };
      const pos = placeFloatingCard({ hostW: f.width, hostH: f.height, sel, cardH: node.scrollHeight });
      if (pos.placement === 'dock') { setAnchor(null); return; }
      Object.assign(node.style, { left: pos.left + 'px', top: pos.top + 'px', width: pos.width + 'px', maxHeight: pos.maxHeight + 'px' });
    };
    adjust();
    const observer = new ResizeObserver(adjust);
    observer.observe(node);
    observer.observe(frame);
    const mutation = new MutationObserver(() => { if (!link.isConnected) setAnchor(null); });
    mutation.observe(frame, { subtree: true, childList: true });
    frame.addEventListener('scroll', adjust, true);
    window.addEventListener('resize', adjust);
    const desc = link.getAttribute('aria-describedby');
    link.setAttribute('aria-describedby', [desc, id].filter(Boolean).join(' '));
    const fallbackLabel = !link.hasAttribute('aria-label') && !link.hasAttribute('aria-labelledby') && !link.title && !link.textContent?.trim()
      ? title(active.target) + ' 참조' : null;
    if (fallbackLabel) link.setAttribute('aria-label', fallbackLabel);
    return () => {
      observer.disconnect(); mutation.disconnect();
      frame.removeEventListener('scroll', adjust, true);
      window.removeEventListener('resize', adjust);
      const rest = (link.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(v => v && v !== id);
      if (rest.length) link.setAttribute('aria-describedby', rest.join(' '));
      else link.removeAttribute('aria-describedby');
      if (fallbackLabel && link.getAttribute('aria-label') === fallbackLabel) link.removeAttribute('aria-label');
    };
  }, [active, frame, id]);

  return active && <div id={id} ref={tip} role="tooltip" data-reader-chrome data-testid="rd-link-preview" data-kind={active.target.kind}
    className="absolute z-20 max-w-full space-y-1 overflow-auto overscroll-contain rounded-sl-card border border-sl-line bg-sl-raised p-3 text-sl-ui break-words text-sl-ink shadow-sl-card">
    <strong>{title(active.target)}</strong>
    <PreviewContent key={id + active.anchor.closest<HTMLElement>('[data-annotation-id]')?.dataset.annotationId} target={active.target} pdf={pdfDocument} />
  </div>;
}
