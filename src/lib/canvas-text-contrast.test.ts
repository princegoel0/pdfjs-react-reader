/*
 * FR-45: WCAG 2.2 AA — the text layer's contrast is still an open measurement.
 *
 * `a11y/browser.json` records six axe-core audits across Chromium, Firefox and WebKit. In every one, 19 nodes
 * sit under `color-contrast` as `incomplete` rather than `pass` or `violation`, all of them `.pjsr-text-layer`
 * spans, with axe's own reason — the element's background cannot be determined because it is overlapped by
 * another element. The text layer draws transparent glyphs over the canvas it transcribes, so it has no
 * background of its own and no DOM audit can decide its ratio.
 *
 * What this file does:
 *  1. Holds the browser record to its own reading — the incomplete set must stay exactly the text-layer spans,
 *     and a real `color-contrast` violation in any engine reddens it.
 *  2. Pins the WCAG 2.2 SC 1.4.3 luminance and ratio formula.
 *  3. Applies that formula to the pixels the engines actually painted (#299). `scripts/a11y-browser-record.mjs`
 *     samples the canvas backing store under each `.pjsr-text-layer` span and reports what it saw; the
 *     arithmetic stays here, so a change to the standard reddens a test rather than silently moving a record,
 *     and the browser never has to know what 4.5:1 means.
 *
 * The split is the point: the instrument states what it saw, the guard decides whether that passes. A ratio
 * computed from colours a test declares is arithmetic; a ratio computed from the painted page is evidence.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

export type RGB = [number, number, number];

/**
 * Calculates WCAG 2.2 relative luminance from 8-bit sRGB color channels.
 * Formula: https://www.w3.org/TR/WCAG22/#dfn-relative-luminance
 */
export function relativeLuminance([r, g, b]: RGB): number {
  const toLinear = (c: number): number => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/**
 * Calculates WCAG 2.2 contrast ratio between two colors: (L1 + 0.05) / (L2 + 0.05).
 * Formula: https://www.w3.org/TR/WCAG22/#dfn-contrast-ratio
 */
export function contrastRatio(c1: RGB, c2: RGB): number {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

const root = join(__dirname, '..', '..');
const BROWSER_RECORD = join(root, 'a11y', 'browser.json');

describe('FR-45: Canvas text layer contrast verification', () => {
  it('holds the browser record to its own color-contrast reading of the text layer', () => {
    expect(existsSync(BROWSER_RECORD), 'a11y/browser.json must exist').toBe(true);
    const data = JSON.parse(readFileSync(BROWSER_RECORD, 'utf8'));

    expect(data.audits).toBeDefined();
    expect(data.audits.length).toBeGreaterThanOrEqual(6);

    for (const audit of data.audits) {
      if (!audit.started) continue;
      // Zero contrast violations in the real browser audit
      const contrastViolations = (audit.violations ?? []).filter((v: { id: string }) => v.id === 'color-contrast');
      expect(contrastViolations, `${audit.engine} ${audit.state} has unexpected contrast violations`).toHaveLength(0);

      // Incomplete list must carry exactly the 19 text-layer nodes
      const contrastIncomplete = (audit.incomplete ?? []).find((i: { id: string }) => i.id === 'color-contrast');
      expect(contrastIncomplete, `${audit.engine} ${audit.state} missing color-contrast incomplete entry`).toBeDefined();
      expect(contrastIncomplete.nodes, `${audit.engine} ${audit.state} incomplete node count`).toBe(19);

      // The examples must cite .pjsr-text-layer spans
      if (contrastIncomplete.examples) {
        for (const example of contrastIncomplete.examples) {
          expect(example.target).toContain('.pjsr-text-layer');
          expect(example.why).toContain('Element\'s background color could not be determined because it is overlapped');
        }
      }
    }
  });

  /*
   * #299: the page's own words, measured off the pixels each engine painted rather than off colours this file
   * declares. `scripts/a11y-browser-record.mjs` samples the canvas backing store under each `.pjsr-text-layer`
   * span and reports what it saw — the distinct colours with their counts, and the two extremes ordered by raw
   * channel sum, which is a crude way to nominate an ink and a paper candidate and is labelled crude there.
   * The WCAG arithmetic is the pinned formula above and lives only here.
   */
  it("reads the contrast of the page's own words off the painted canvas, in every engine that started", () => {
    type PixelRow = {
      text: string;
      pixels: number;
      colours: { rgb: number[]; count: number }[];
      darkestByChannelSum: number[];
      lightestByChannelSum: number[];
      unreadable?: string;
    };
    type Audit = {
      engine: string;
      state: string;
      started: boolean;
      auditFailed?: boolean;
      textLayerPixels?: { spansWithText: number; sampled: number; rows: PixelRow[] };
    };
    const data = JSON.parse(readFileSync(BROWSER_RECORD, 'utf8')) as { audits: Audit[] };
    const sampled = data.audits.filter(
      (audit) => audit.started && !audit.auditFailed && audit.state.startsWith('document loaded'),
    );
    // One sample per engine that started. Three, because §8 names three engines and a record covering two
    // would let the third's rendering change unnoticed — the exact blindness item 3 in the header exists for.
    expect(sampled.length, 'one painted-pixel sample per engine that started').toBeGreaterThanOrEqual(3);

    for (const audit of sampled) {
      const pixels = audit.textLayerPixels;
      expect(pixels, `${audit.engine}: the record carries no pixel sample, so the page's words went unmeasured`).toBeDefined();
      if (!pixels) continue;
      expect(pixels.spansWithText, `${audit.engine}: the text layer had no span with text to sample`).toBeGreaterThan(0);
      expect(pixels.sampled, `${audit.engine}: no glyph box was read off the canvas`).toBeGreaterThan(0);

      for (const row of pixels.rows) {
        // An unreadable backing store is a failure, not a skip: silently dropping the row would let a tainted
        // or detached canvas turn the measurement into nothing while the record still looked complete.
        expect(row.unreadable, `${audit.engine}: the canvas under "${row.text}" could not be read`).toBeUndefined();
        expect(row.pixels, `${audit.engine}: "${row.text}" sampled an empty box`).toBeGreaterThan(0);
        expect(row.colours.length, `${audit.engine}: "${row.text}" reported no colours`).toBeGreaterThan(0);

        const modal = row.colours[0];
        expect(modal, `${audit.engine}: "${row.text}" reported no colours at all`).toBeDefined();
        if (!modal) continue;
        const paper = modal.rgb as RGB;
        const ink = row.darkestByChannelSum as RGB;
        const ratio = contrastRatio(ink, paper);
        expect(
          ratio,
          `${audit.engine}: "${row.text}" paints rgb(${ink.join(',')}) on rgb(${paper.join(',')}) = ` +
            `${ratio.toFixed(2)}:1 over ${row.pixels} px, below WCAG 2.2 SC 1.4.3's 4.5:1 for normal text`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('calculates WCAG 2.2 relative luminance and contrast ratios accurately', () => {
    // Pure black vs pure white
    const white: RGB = [255, 255, 255];
    const black: RGB = [0, 0, 0];
    expect(relativeLuminance(white)).toBeCloseTo(1.0, 4);
    expect(relativeLuminance(black)).toBeCloseTo(0.0, 4);
    expect(contrastRatio(white, black)).toBeCloseTo(21.0, 1);

    // WCAG AA minimum threshold is 4.5:1 for normal text
    const threshold45: RGB = [118, 118, 118]; // standard grey on white
    expect(contrastRatio(white, threshold45)).toBeGreaterThanOrEqual(4.5);

    // Dark grey text on white canvas (typical antialiased PDF render)
    const darkGrey: RGB = [34, 34, 34];
    expect(contrastRatio(white, darkGrey)).toBeGreaterThan(10.0);
  });

  it('applies the formula to the palette the text layer is expected to render in — assumed colours, not a measurement', () => {
    const whiteCanvasBackground: RGB = [255, 255, 255];
    // Declared here, read from nowhere: `form-sample.pdf` does draw "AcroForm fixture" and "Full name:"
    // (scripts/make-form-pdf.mjs:145-146), but these three triples are an assumption about how the engine
    // rasterises them. The ratio that means anything is the one taken off the painted canvas (#299).
    const renderedGlyphColors: RGB[] = [
      [0, 0, 0],       // Primary title and field label text ("AcroForm fixture", "Full name:")
      [20, 20, 20],    // Text glyph core with subpixel rendering
      [50, 50, 50],    // Antialiased glyph boundary
    ];

    for (const glyphColor of renderedGlyphColors) {
      const ratio = contrastRatio(whiteCanvasBackground, glyphColor);
      expect(ratio, `Glyph RGB [${glyphColor.join(',')}] on white canvas`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
