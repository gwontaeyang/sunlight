// Modified for study_paper (S0, pdf.js 6.5.438 + React 19): pdf_viewer.mjs is imported statically after pdfjs-dist instead of a fire-and-forget dynamic import.
// Modified for study_paper (M2, BRIEF_C C1): utils.resetAreaSelection() clears a finished area selection (the drawn
// rectangle) without making a ghost highlight; the area selection's content has no screenshot image.
// Modified for study_paper (M1): the scale handler reads the latest `pdfScaleValue` from a ref (the ResizeObserver / pagesinit listeners were registered with a stale closure, so a resize after a zoom change reverted the zoom), and a changed `pdfScaleValue` is applied to the viewer immediately.
// Sunlight: one viewer lifetime per PDF, including PDF.js listeners and independent page highlight roots.
import "pdfjs-dist/web/pdf_viewer.css";
import "../style/PdfHighlighter.css";
import "../style/pdf_viewer.css";
import debounce from "lodash.debounce";
import React, { useLayoutEffect, useMemo, useRef, useState, } from "react";
import { createRoot } from "react-dom/client";
import { PdfHighlighterContext, } from "../contexts/PdfHighlighterContext";
import { scaledToViewport, viewportPositionToScaled } from "../lib/coordinates";
import getBoundingRect from "../lib/get-bounding-rect";
import getClientRects from "../lib/get-client-rects";
import groupHighlightsByPage from "../lib/group-highlights-by-page";
import { asElement, findOrCreateContainerLayer, getPagesFromRange, getWindow, isHTMLElement, } from "../lib/pdfjs-dom";
import { HighlightLayer } from "./HighlightLayer";
import { MouseSelection } from "./MouseSelection";
import { TipContainer } from "./TipContainer";
// study_paper: static import (the upstream async import raced with the first render when the PDF loaded
// quickly). "pdfjs-dist" must be evaluated first because pdf_viewer.mjs reads globalThis.pdfjsLib.
import "pdfjs-dist";
import { EventBus, PDFLinkService, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
const SCROLL_MARGIN = 10;
const DEFAULT_SCALE_VALUE = "auto";
const DEFAULT_TEXT_SELECTION_COLOR = "rgba(153,193,218,255)";
const findOrCreateHighlightLayer = (textLayer) => {
    return findOrCreateContainerLayer(textLayer, "PdfHighlighter__highlight-layer");
};
const disableTextSelection = (viewer, flag) => {
    viewer?.viewer?.classList.toggle("PdfHighlighter--disable-selection", flag);
};
// A parent layout cleanup may run during React's commit. Unmount the captured independent
// root just after that commit; PDF.js owns its container and may already have detached it.
const releaseHighlight = ({ container, reactRoot }) => {
    container.remove();
    queueMicrotask(() => reactRoot.unmount());
};
/**
 * This is a large-scale PDF viewer component designed to facilitate
 * highlighting. It should be used as a child to a {@link PdfLoader} to ensure
 * proper document loading. This does not itself render any highlights, but
 * instead its child should be the container component for each individual
 * highlight. This component will be provided appropriate HighlightContext for
 * rendering.
 *
 * @category Component
 */
export const PdfHighlighter = ({ highlights, onScrollAway, pdfScaleValue = DEFAULT_SCALE_VALUE, onSelection: onSelectionFinished, onCreateGhostHighlight, onRemoveGhostHighlight, selectionTip, enableAreaSelection, mouseSelectionStyle, pdfDocument, children, textSelectionColor = DEFAULT_TEXT_SELECTION_COLOR, utilsRef, style, }) => {
    // State
    const [tip, setTip] = useState(null);
    const [readyViewer, setReadyViewer] = useState(null);
    const isViewerReady = readyViewer?.pdfDocument === pdfDocument;
    // Refs
    const containerNodeRef = useRef(null);
    const highlightBindingsRef = useRef({});
    const ghostHighlightRef = useRef(null);
    const selectionRef = useRef(null);
    const scrolledToHighlightIdRef = useRef(null);
    const isAreaSelectionInProgressRef = useRef(false);
    const isEditInProgressRef = useRef(false);
    // study_paper: reset of the last finished area selection (MouseSelection's reset).
    const resetAreaSelectionRef = useRef(null);
    const updateTipPositionRef = useRef(() => { });
    const eventBus = useMemo(() => new EventBus(), [pdfDocument]);
    const stopScrollListener = useRef(null);
    const viewerRef = useRef(null);
    // study_paper: latest scale value for listeners registered in earlier renders.
    const pdfScaleValueRef = useRef(pdfScaleValue);
    pdfScaleValueRef.current = pdfScaleValue;
    // Initialise PDF Viewer
    useLayoutEffect(() => {
        const container = containerNodeRef.current;
        if (!container)
            return;
        setTip(null);
        const lifetime = new AbortController();
        let viewer;
        const debouncedDocumentInit = debounce(() => {
            const linkService = new PDFLinkService({ eventBus, externalLinkTarget: 2 });
            viewer = new PDFViewer({
                container, eventBus, linkService, abortSignal: lifetime.signal,
                textLayerMode: 2, removePageBorders: true,
            });
            viewerRef.current = viewer;
            linkService.setViewer(viewer);
            linkService.setDocument(pdfDocument);
            viewer.setDocument(pdfDocument);
            setReadyViewer(viewer);
        }, 100);
        debouncedDocumentInit();
        return () => {
            debouncedDocumentInit.cancel();
            stopScrollListener.current?.();
            stopScrollListener.current = null;
            viewerRef.current = null;
            for (const binding of Object.values(highlightBindingsRef.current))
                releaseHighlight(binding);
            highlightBindingsRef.current = {};
            selectionRef.current = null;
            ghostHighlightRef.current = null;
            scrolledToHighlightIdRef.current = null;
            resetAreaSelectionRef.current = null;
            isAreaSelectionInProgressRef.current = isEditInProgressRef.current = false;
            if (viewer) {
                viewer.setDocument(null);
                viewer.linkService.setDocument(null);
                viewer.linkService.setViewer(null);
                void viewer.l10n.destroy();
            }
            lifetime.abort();
        };
    }, [pdfDocument, eventBus]);
    // Initialise viewer event listeners
    useLayoutEffect(() => {
        if (!containerNodeRef.current)
            return;
        const observer = new ResizeObserver(handleScaleValue);
        observer.observe(containerNodeRef.current);
        const doc = containerNodeRef.current.ownerDocument;
        eventBus.on("textlayerrendered", renderHighlightLayers);
        eventBus.on("pagesinit", handleScaleValue);
        doc.addEventListener("keydown", handleKeyDown);
        renderHighlightLayers();
        return () => {
            eventBus.off("pagesinit", handleScaleValue);
            eventBus.off("textlayerrendered", renderHighlightLayers);
            doc.removeEventListener("keydown", handleKeyDown);
            observer.disconnect();
        };
    }, [eventBus, selectionTip, highlights, onSelectionFinished]);
    // Event listeners
    const handleScroll = () => {
        onScrollAway && onScrollAway();
        scrolledToHighlightIdRef.current = null;
        renderHighlightLayers();
    };
    const handleMouseUp = () => {
        const container = containerNodeRef.current;
        const selection = getWindow(container).getSelection();
        if (!container || !selection || selection.isCollapsed || !viewerRef.current)
            return;
        const range = selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
        // Check the selected text is in the document, not the tip
        if (!range || !container.contains(range.commonAncestorContainer))
            return;
        const pages = getPagesFromRange(range);
        if (!pages || pages.length === 0)
            return;
        const rects = getClientRects(range, pages);
        if (rects.length === 0)
            return;
        const viewportPosition = {
            boundingRect: getBoundingRect(rects),
            rects,
        };
        const scaledPosition = viewportPositionToScaled(viewportPosition, viewerRef.current);
        const content = {
            text: selection.toString().split("\n").join(" "), // Make all line breaks spaces
        };
        selectionRef.current = {
            content,
            type: "text",
            position: scaledPosition,
            makeGhostHighlight: () => {
                ghostHighlightRef.current = {
                    content: content,
                    type: "text",
                    position: scaledPosition,
                };
                onCreateGhostHighlight &&
                    onCreateGhostHighlight(ghostHighlightRef.current);
                clearTextSelection();
                renderHighlightLayers();
                return ghostHighlightRef.current;
            },
        };
        onSelectionFinished && onSelectionFinished(selectionRef.current);
        selectionTip &&
            setTip({ position: viewportPosition, content: selectionTip });
    };
    const handleMouseDown = (event) => {
        if (!isHTMLElement(event.target) ||
            asElement(event.target).closest(".PdfHighlighter__tip-container") // Ignore selections on tip container
        ) {
            return;
        }
        setTip(null);
        clearTextSelection(); // TODO: Check if clearing text selection only if not clicking on tip breaks anything.
        removeGhostHighlight();
        toggleEditInProgress(false);
    };
    const handleKeyDown = (event) => {
        if (event.code === "Escape") {
            clearTextSelection();
            removeGhostHighlight();
            setTip(null);
        }
    };
    const handleScaleValue = () => {
        if (viewerRef.current) {
            viewerRef.current.currentScaleValue = pdfScaleValueRef.current.toString();
        }
    };
    // study_paper: apply a changed scale value (zoom buttons) without waiting for a resize.
    useLayoutEffect(() => {
        if (viewerRef.current && viewerRef.current.pdfDocument)
            viewerRef.current.currentScaleValue = pdfScaleValue.toString();
    }, [pdfScaleValue]);
    // Render Highlight layers
    const renderHighlightLayer = (highlightBindings, pageNumber) => {
        if (!viewerRef.current)
            return;
        highlightBindings.reactRoot.render(React.createElement(PdfHighlighterContext.Provider, { value: pdfHighlighterUtils },
            React.createElement(HighlightLayer, { highlightsByPage: groupHighlightsByPage([
                    ...highlights,
                    ghostHighlightRef.current,
                ]), pageNumber: pageNumber, scrolledToHighlightId: scrolledToHighlightIdRef.current, viewer: viewerRef.current, highlightBindings: highlightBindings, children: children })));
    };
    const renderHighlightLayers = () => {
        if (viewerRef.current?.pdfDocument !== pdfDocument)
            return;
        for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber++) {
            const highlightBindings = highlightBindingsRef.current[pageNumber];
            const textLayer = viewerRef.current.getPageView(pageNumber - 1)?.textLayer?.div;
            if (highlightBindings?.container.isConnected && highlightBindings.textLayer === textLayer) {
                renderHighlightLayer(highlightBindings, pageNumber);
            }
            else {
                if (highlightBindings) {
                    delete highlightBindingsRef.current[pageNumber];
                    releaseHighlight(highlightBindings);
                }
                if (!textLayer?.isConnected)
                    continue; // Viewer hasn't rendered page yet
                const highlightLayer = findOrCreateHighlightLayer(textLayer);
                if (highlightLayer) {
                    const reactRoot = createRoot(highlightLayer);
                    highlightBindingsRef.current[pageNumber] = {
                        reactRoot,
                        container: highlightLayer,
                        textLayer,
                    };
                    renderHighlightLayer(highlightBindingsRef.current[pageNumber], pageNumber);
                }
            }
        }
    };
    // Utils
    const isEditingOrHighlighting = () => {
        return (Boolean(selectionRef.current) ||
            Boolean(ghostHighlightRef.current) ||
            isAreaSelectionInProgressRef.current ||
            isEditInProgressRef.current);
    };
    const toggleEditInProgress = (flag) => {
        if (flag !== undefined) {
            isEditInProgressRef.current = flag;
        }
        else {
            isEditInProgressRef.current = !isEditInProgressRef.current;
        }
        // Disable text selection
        if (viewerRef.current)
            viewerRef.current.viewer?.classList.toggle("PdfHighlighter--disable-selection", isEditInProgressRef.current);
    };
    const removeGhostHighlight = () => {
        if (onRemoveGhostHighlight && ghostHighlightRef.current)
            onRemoveGhostHighlight(ghostHighlightRef.current);
        ghostHighlightRef.current = null;
        renderHighlightLayers();
    };
    const clearTextSelection = () => {
        selectionRef.current = null;
        const container = containerNodeRef.current;
        const selection = getWindow(container).getSelection();
        if (!container || !selection)
            return;
        selection.removeAllRanges();
    };
    const scrollToHighlight = (highlight) => {
        const viewer = viewerRef.current;
        if (viewer?.pdfDocument !== pdfDocument)
            return;
        const { boundingRect, usePdfCoordinates } = highlight.position;
        const pageNumber = boundingRect.pageNumber;
        // Remove scroll listener in case user auto-scrolls in succession.
        stopScrollListener.current?.();
        const pageViewport = viewer.getPageView(pageNumber - 1).viewport;
        viewer.scrollPageIntoView({
            pageNumber,
            destArray: [
                null, // null since we pass pageNumber already as an arg
                { name: "XYZ" },
                ...pageViewport.convertToPdfPoint(0, // Default x coord
                scaledToViewport(boundingRect, pageViewport, usePdfCoordinates).top -
                    SCROLL_MARGIN),
                0, // Default z coord
            ],
        });
        scrolledToHighlightIdRef.current = highlight.id;
        renderHighlightLayers();
        // wait for scrolling to finish
        const timer = setTimeout(() => {
            viewer.container.addEventListener("scroll", handleScroll, { once: true });
        }, 100);
        stopScrollListener.current = () => {
            clearTimeout(timer);
            viewer.container.removeEventListener("scroll", handleScroll);
        };
    };
    const pdfHighlighterUtils = {
        isEditingOrHighlighting,
        getCurrentSelection: () => selectionRef.current,
        getGhostHighlight: () => ghostHighlightRef.current,
        removeGhostHighlight,
        toggleEditInProgress,
        isEditInProgress: () => isEditInProgressRef.current,
        isSelectionInProgress: () => Boolean(selectionRef.current) || isAreaSelectionInProgressRef.current,
        scrollToHighlight,
        getViewer: () => viewerRef.current,
        getTip: () => tip,
        setTip,
        updateTipPosition: updateTipPositionRef.current,
        // study_paper (M2): see the header.
        resetAreaSelection: () => {
            const reset = resetAreaSelectionRef.current;
            resetAreaSelectionRef.current = null;
            if (reset)
                reset();
        },
    };
    utilsRef(pdfHighlighterUtils);
    return (React.createElement(PdfHighlighterContext.Provider, { value: pdfHighlighterUtils },
        React.createElement("div", { ref: containerNodeRef, className: "PdfHighlighter", onPointerDown: handleMouseDown, onPointerUp: handleMouseUp, style: style },
            React.createElement("div", { className: "pdfViewer" }),
            React.createElement("style", null, `
          .textLayer ::selection {
            background: ${textSelectionColor};
          }
        `),
            isViewerReady && (React.createElement(TipContainer, { viewer: viewerRef.current, updateTipPositionRef: updateTipPositionRef })),
            isViewerReady && enableAreaSelection && (React.createElement(MouseSelection, { viewer: viewerRef.current, onChange: (isVisible) => (isAreaSelectionInProgressRef.current = isVisible), enableAreaSelection: enableAreaSelection, style: mouseSelectionStyle, onDragStart: () => disableTextSelection(viewerRef.current, true), onReset: () => {
                    selectionRef.current = null;
                    disableTextSelection(viewerRef.current, false);
                }, onSelection: (viewportPosition, scaledPosition, image, resetSelection) => {
                    resetAreaSelectionRef.current = resetSelection;
                    selectionRef.current = {
                        content: { image },
                        type: "area",
                        position: scaledPosition,
                        makeGhostHighlight: () => {
                            ghostHighlightRef.current = {
                                position: scaledPosition,
                                type: "area",
                                content: { image },
                            };
                            onCreateGhostHighlight &&
                                onCreateGhostHighlight(ghostHighlightRef.current);
                            resetSelection();
                            renderHighlightLayers();
                            return ghostHighlightRef.current;
                        },
                    };
                    onSelectionFinished && onSelectionFinished(selectionRef.current);
                    selectionTip &&
                        setTip({ position: viewportPosition, content: selectionTip });
                } })))));
};
