import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Printer, Scissors, X } from 'lucide-react';
import type { DocumentPrintMode } from '../shared/types.ts';

interface PrintDocumentShellProps {
  title: string;
  documentNumber: string;
  defaultPrintMode?: DocumentPrintMode;
  isReprint: boolean;
  printCount: number;
  leftCopyLabel: string;
  rightCopyLabel: string;
  singleCopyLabel?: string;
  renderCopy: (copyLabel: string, printMode: DocumentPrintMode) => ReactNode;
  onBeforePrint?: (printMode: DocumentPrintMode) => Promise<{ printCount: number; isReprint: boolean } | void>;
  onClose: () => void;
}

export function PrintDocumentShell({
  title,
  documentNumber,
  defaultPrintMode = 'a4-dual',
  isReprint,
  printCount,
  leftCopyLabel,
  rightCopyLabel,
  singleCopyLabel,
  renderCopy,
  onBeforePrint,
  onClose,
}: PrintDocumentShellProps) {
  const [printMode, setPrintMode] = useState<DocumentPrintMode>(defaultPrintMode);
  const [printing, setPrinting] = useState(false);

  useEffect(() => {
    setPrintMode(defaultPrintMode);
  }, [defaultPrintMode, documentNumber]);

  // Add body marker + exact @page stylesheet while preview portal is mounted
  useEffect(() => {
    document.body.classList.add('has-print-doc');
    const styleId = 'erp-dynamic-page-size';
    let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = styleId;
      document.head.appendChild(styleEl);
    }
    styleEl.textContent =
      printMode === 'a4-dual'
        ? '@media print { @page { size: 297mm 210mm; margin: 0; } }'
        : '@media print { @page { size: 148mm 210mm; margin: 0; } }';

    return () => {
      document.body.classList.remove('has-print-doc');
      const existing = document.getElementById(styleId);
      if (existing) existing.remove();
    };
  }, [printMode]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handlePrint = async () => {
    setPrinting(true);
    try {
      if (onBeforePrint) {
        await onBeforePrint(printMode);
      }
      // Allow React to flush updated ORIGINAL/REPRINT badge before invoking print dialog
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      window.print();
    } finally {
      setPrinting(false);
    }
  };

  const sheetClass =
    printMode === 'a4-dual'
      ? 'print-doc-sheet print-doc-sheet--a4-dual'
      : 'print-doc-sheet print-doc-sheet--a5-single';

  return createPortal(
    <div
      className="print-doc-portal fixed inset-0 z-50 bg-slate-900/75 flex flex-col overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-label={`${title} — ${documentNumber}`}
      data-print-mode={printMode}
    >
      {/* Screen-only toolbar */}
      <div className="no-print bg-white border-b border-slate-200 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0 shadow-sm">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-display text-sm font-bold text-slate-900 truncate">
              {title}
            </span>
            <span className="font-mono text-xs font-bold text-[#DC2626] bg-red-50 border border-red-200 px-2 py-0.5 rounded">
              {documentNumber}
            </span>
            <span
              className={`text-[11px] font-mono font-bold px-2 py-0.5 rounded border ${
                isReprint
                  ? 'bg-amber-50 text-amber-800 border-amber-300'
                  : 'bg-slate-100 text-slate-700 border-slate-300'
              }`}
            >
              {isReprint ? `REPRINT (#${printCount})` : 'ORIGINAL'}
            </span>
          </div>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {printMode === 'a4-dual'
              ? 'A4 Landscape (297 × 210 mm) · Two portrait halves (148.5 × 210 mm each) with center cutting guide'
              : 'A5 Portrait (148 × 210 mm) · Single standalone copy, no cutting guide'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex rounded-lg border border-slate-300 bg-slate-50 p-0.5 text-xs"
            role="group"
            aria-label="Select print paper layout"
          >
            <button
              type="button"
              onClick={() => setPrintMode('a4-dual')}
              className={`px-2.5 py-1.5 rounded-md font-semibold transition ${
                printMode === 'a4-dual'
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'text-slate-700 hover:bg-slate-200/70'
              }`}
              data-testid="print-mode-a4-dual"
            >
              A4 Dual-Copy
            </button>
            <button
              type="button"
              onClick={() => setPrintMode('a5-single')}
              className={`px-2.5 py-1.5 rounded-md font-semibold transition ${
                printMode === 'a5-single'
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'text-slate-700 hover:bg-slate-200/70'
              }`}
              data-testid="print-mode-a5-single"
            >
              Individual A5
            </button>
          </div>

          <button
            type="button"
            disabled={printing}
            onClick={() => void handlePrint()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#DC2626] hover:bg-[#b91c1c] disabled:opacity-60 text-white rounded-lg text-xs font-semibold"
            data-testid="print-document-btn"
          >
            <Printer className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{printing ? 'Preparing...' : 'Print / Save PDF'}</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close document preview"
            className="p-2 rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Scrollable preview area on screen, exact 1:1 millimeter sheet when printed */}
      <div className="print-doc-viewport flex-1 overflow-auto p-4 sm:p-8 flex items-start justify-center bg-slate-800/40">
        <div className="print-doc-scale-frame shadow-2xl border border-slate-300 bg-white">
          <div className={sheetClass} data-testid="print-sheet">
            {printMode === 'a4-dual' ? (
              <>
                <div className="print-doc-panel" data-testid="print-panel-left">
                  {renderCopy(leftCopyLabel, 'a4-dual')}
                </div>
                <div className="print-doc-panel" data-testid="print-panel-right">
                  {renderCopy(rightCopyLabel, 'a4-dual')}
                </div>
                <div className="print-doc-cut-guide" aria-hidden="true" data-testid="print-cut-guide">
                  <span className="print-doc-cut-label print-doc-cut-label--top">
                    <span className="inline-flex items-center gap-1">
                      <Scissors className="w-2.5 h-2.5 inline" />
                      CUT HERE
                    </span>
                  </span>
                  <span className="print-doc-cut-label print-doc-cut-label--bottom">
                    CUT HERE
                  </span>
                </div>
              </>
            ) : (
              <div className="print-doc-panel" data-testid="print-panel-single">
                {renderCopy(singleCopyLabel ?? leftCopyLabel, 'a5-single')}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
