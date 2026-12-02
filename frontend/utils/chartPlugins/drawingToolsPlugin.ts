import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  PrimitiveHoveredItem,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from 'lightweight-charts';
import type { ChartDrawingObject } from '../chartLayoutEngine.ts';

interface RenderedDrawingItem {
  id: string;
  type: ChartDrawingObject['type'];
  x1: number;
  y1: number;
  x2?: number;
  y2?: number;
  color: string;
  label?: string;
  selected: boolean;
  isPreview: boolean;
}

function hexToRgba(hex: string, alpha: number): string {
  const cleaned = hex.replace('#', '');
  const full =
    cleaned.length === 3
      ? cleaned
          .split('')
          .map((c) => c + c)
          .join('')
      : cleaned;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return `rgba(37, 99, 235, ${alpha})`;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function distancePointToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

/**
 * Optional magnet-to-bar helper: snaps a raw price coordinate to the nearest OHLC value on that bar.
 */
export function snapPriceToBar(
  rawPrice: number,
  bar: { open: number; high: number; low: number; close: number } | null | undefined,
  magnetEnabled: boolean
): number {
  if (!magnetEnabled || !bar || !Number.isFinite(rawPrice)) {
    return Number(rawPrice.toFixed(6));
  }
  const candidates = [bar.open, bar.high, bar.low, bar.close].filter(
    (v) => Number.isFinite(v) && v > 0
  );
  if (candidates.length === 0) return Number(rawPrice.toFixed(6));

  let closest = candidates[0];
  let bestDist = Math.abs(rawPrice - closest);
  for (let i = 1; i < candidates.length; i++) {
    const d = Math.abs(rawPrice - candidates[i]);
    if (d < bestDist) {
      bestDist = d;
      closest = candidates[i];
    }
  }
  return Number(closest.toFixed(6));
}

class DrawingToolsRenderer implements IPrimitivePaneRenderer {
  private items: RenderedDrawingItem[];
  private isDark: boolean;

  constructor(items: RenderedDrawingItem[], isDark: boolean) {
    this.items = items;
    this.isDark = isDark;
  }

  draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0]): void {
    if (this.items.length === 0) return;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.save();

      for (const item of this.items) {
        ctx.save();
        if (item.isPreview) {
          ctx.setLineDash([5, 4]);
          ctx.globalAlpha = 0.85;
        }

        if (item.type === 'trendline' && item.x2 !== undefined && item.y2 !== undefined) {
          ctx.strokeStyle = item.color;
          ctx.lineWidth = item.selected ? 2.4 : 1.75;
          ctx.beginPath();
          ctx.moveTo(item.x1, item.y1);
          ctx.lineTo(item.x2, item.y2);
          ctx.stroke();

          if (item.label) {
            const mx = (item.x1 + item.x2) / 2;
            const my = (item.y1 + item.y2) / 2 - 8;
            ctx.font = '600 10px ui-sans-serif, system-ui, -apple-system, sans-serif';
            ctx.fillStyle = item.color;
            ctx.textAlign = 'center';
            ctx.fillText(item.label, mx, my);
          }

          if (item.selected || item.isPreview) {
            this.drawHandle(ctx, item.x1, item.y1, item.color);
            this.drawHandle(ctx, item.x2, item.y2, item.color);
          }
        } else if (item.type === 'rectangle' && item.x2 !== undefined && item.y2 !== undefined) {
          const left = Math.min(item.x1, item.x2);
          const top = Math.min(item.y1, item.y2);
          const width = Math.max(2, Math.abs(item.x2 - item.x1));
          const height = Math.max(2, Math.abs(item.y2 - item.y1));

          ctx.fillStyle = hexToRgba(item.color, item.selected ? 0.2 : 0.12);
          ctx.fillRect(left, top, width, height);

          ctx.strokeStyle = item.color;
          ctx.lineWidth = item.selected ? 2 : 1.35;
          ctx.strokeRect(left + 0.5, top + 0.5, Math.max(1, width - 1), Math.max(1, height - 1));

          if (item.label) {
            ctx.font = '600 10px ui-sans-serif, system-ui, -apple-system, sans-serif';
            ctx.fillStyle = item.color;
            ctx.textAlign = 'left';
            ctx.fillText(item.label, left + 6, top + 13);
          }

          if (item.selected || item.isPreview) {
            this.drawHandle(ctx, item.x1, item.y1, item.color);
            this.drawHandle(ctx, item.x2, item.y2, item.color);
          }
        } else if (item.type === 'vertical') {
          ctx.strokeStyle = item.color;
          ctx.lineWidth = item.selected ? 2 : 1.4;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(Math.round(item.x1) + 0.5, 0);
          ctx.lineTo(Math.round(item.x1) + 0.5, mediaSize.height);
          ctx.stroke();

          ctx.setLineDash([]);
          const tagText = item.label || 'Event';
          ctx.font = '600 10px ui-sans-serif, system-ui, -apple-system, sans-serif';
          const tw = ctx.measureText(tagText).width;
          const badgeW = tw + 12;
          const badgeH = 18;
          const bx = Math.max(4, Math.min(mediaSize.width - badgeW - 4, item.x1 - badgeW / 2));
          const by = 8;

          ctx.fillStyle = item.color;
          ctx.fillRect(bx, by, badgeW, badgeH);
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(tagText, bx + badgeW / 2, by + badgeH / 2);

          if (item.selected) {
            this.drawHandle(ctx, item.x1, mediaSize.height / 2, item.color);
          }
        }

        ctx.restore();
      }

      ctx.restore();
    });
  }

  private drawHandle(ctx: CanvasRenderingContext2D, x: number, y: number, color: string) {
    ctx.save();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = this.isDark ? '#0f172a' : '#ffffff';
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }
}

class DrawingToolsPaneView implements IPrimitivePaneView {
  private rendererImpl: DrawingToolsRenderer = new DrawingToolsRenderer([], false);

  update(items: RenderedDrawingItem[], isDark: boolean): void {
    this.rendererImpl = new DrawingToolsRenderer(items, isDark);
  }

  zOrder(): PrimitivePaneViewZOrder {
    return 'top';
  }

  renderer(): IPrimitivePaneRenderer | null {
    return this.rendererImpl;
  }
}

/**
 * Interactive Lightweight Charts v5 ISeriesPrimitive for persistent technical annotations:
 * Trendlines, Support/Resistance Rectangles, and Vertical Event Lines with hit-testing & selection.
 */
export class DrawingToolsPlugin implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdateCb: (() => void) | null = null;
  private drawings: ChartDrawingObject[] = [];
  private preview: ChartDrawingObject | null = null;
  private selectedId: string | null = null;
  private isDark = false;
  private renderedCache: RenderedDrawingItem[] = [];
  private readonly paneView = new DrawingToolsPaneView();

  attached(param: SeriesAttachedParameter<Time>): void {
    this.chart = param.chart;
    this.series = param.series;
    this.requestUpdateCb = param.requestUpdate;
    this.updateAllViews();
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdateCb = null;
  }

  setDrawings(drawings: ChartDrawingObject[]): void {
    this.drawings = drawings;
    this.updateAllViews();
    this.requestUpdateCb?.();
  }

  setPreview(preview: ChartDrawingObject | null): void {
    this.preview = preview;
    this.updateAllViews();
    this.requestUpdateCb?.();
  }

  setSelectedId(selectedId: string | null): void {
    if (this.selectedId === selectedId) return;
    this.selectedId = selectedId;
    this.updateAllViews();
    this.requestUpdateCb?.();
  }

  setTheme(isDark: boolean): void {
    if (this.isDark === isDark) return;
    this.isDark = isDark;
    this.updateAllViews();
    this.requestUpdateCb?.();
  }

  findDrawingAtPoint(x: number, y: number): string | null {
    for (let i = this.renderedCache.length - 1; i >= 0; i--) {
      const item = this.renderedCache[i];
      if (item.isPreview) continue;

      if (item.type === 'vertical') {
        if (Math.abs(x - item.x1) <= 8) return item.id;
      } else if (item.type === 'trendline' && item.x2 !== undefined && item.y2 !== undefined) {
        const dist = distancePointToSegment(x, y, item.x1, item.y1, item.x2, item.y2);
        if (dist <= 9) return item.id;
      } else if (item.type === 'rectangle' && item.x2 !== undefined && item.y2 !== undefined) {
        const left = Math.min(item.x1, item.x2);
        const right = Math.max(item.x1, item.x2);
        const top = Math.min(item.y1, item.y2);
        const bottom = Math.max(item.y1, item.y2);
        const nearBorder =
          (x >= left - 6 && x <= right + 6 && (Math.abs(y - top) <= 7 || Math.abs(y - bottom) <= 7)) ||
          (y >= top - 6 && y <= bottom + 6 && (Math.abs(x - left) <= 7 || Math.abs(x - right) <= 7));
        const inside = x >= left && x <= right && y >= top && y <= bottom;
        if (nearBorder || inside) return item.id;
      }
    }
    return null;
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const id = this.findDrawingAtPoint(x, y);
    if (!id) return null;
    return {
      externalId: id,
      zOrder: 'top',
      cursorStyle: 'pointer',
    };
  }

  updateAllViews(): void {
    if (!this.chart || !this.series) {
      this.renderedCache = [];
      this.paneView.update([], this.isDark);
      return;
    }

    const timeScale = this.chart.timeScale();
    const all: Array<{ obj: ChartDrawingObject; isPreview: boolean }> = this.drawings.map((obj) => ({
      obj,
      isPreview: false,
    }));
    if (this.preview) {
      all.push({ obj: this.preview, isPreview: true });
    }

    const rendered: RenderedDrawingItem[] = [];
    for (const { obj, isPreview } of all) {
      const x1 = timeScale.timeToCoordinate(obj.p1.time as Time);
      const y1 = this.series.priceToCoordinate(obj.p1.price);
      if (x1 === null || y1 === null) continue;

      if (obj.type === 'vertical') {
        rendered.push({
          id: obj.id,
          type: obj.type,
          x1,
          y1,
          color: obj.color,
          label: obj.label,
          selected: !isPreview && obj.id === this.selectedId,
          isPreview,
        });
        continue;
      }

      if (!obj.p2) continue;
      const x2 = timeScale.timeToCoordinate(obj.p2.time as Time);
      const y2 = this.series.priceToCoordinate(obj.p2.price);
      if (x2 === null || y2 === null) continue;

      rendered.push({
        id: obj.id,
        type: obj.type,
        x1,
        y1,
        x2,
        y2,
        color: obj.color,
        label: obj.label,
        selected: !isPreview && obj.id === this.selectedId,
        isPreview,
      });
    }

    this.renderedCache = rendered;
    this.paneView.update(rendered, this.isDark);
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.paneView];
  }
}
