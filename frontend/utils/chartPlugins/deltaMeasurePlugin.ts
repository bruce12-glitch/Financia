import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from 'lightweight-charts';

export interface DeltaMeasurePoint {
  time: string;
  price: number;
}

export interface DeltaMeasureState {
  start: DeltaMeasurePoint;
  end: DeltaMeasurePoint;
  barCount: number;
  calendarDays: number;
}

interface ComputedMeasureGeometry {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  priceDelta: number;
  pctDelta: number;
  barCount: number;
  calendarDays: number;
  currencySymbol: string;
  isDark: boolean;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

class DeltaMeasureRenderer implements IPrimitivePaneRenderer {
  private geometry: ComputedMeasureGeometry | null;

  constructor(geometry: ComputedMeasureGeometry | null) {
    this.geometry = geometry;
  }

  draw(target: Parameters<IPrimitivePaneRenderer['draw']>[0]): void {
    const g = this.geometry;
    if (!g) return;

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const left = Math.min(g.x1, g.x2);
      const right = Math.max(g.x1, g.x2);
      const top = Math.min(g.y1, g.y2);
      const bottom = Math.max(g.y1, g.y2);
      const width = Math.max(2, right - left);
      const height = Math.max(2, bottom - top);

      const isPositive = g.priceDelta >= 0;
      const fillColor = isPositive
        ? g.isDark
          ? 'rgba(16, 185, 129, 0.16)'
          : 'rgba(16, 185, 129, 0.13)'
        : g.isDark
          ? 'rgba(244, 63, 94, 0.17)'
          : 'rgba(225, 29, 72, 0.12)';
      const strokeColor = isPositive
        ? g.isDark
          ? '#34d399'
          : '#059669'
        : g.isDark
          ? '#fb7185'
          : '#e11d48';

      ctx.save();

      // Translucent delta box
      ctx.fillStyle = fillColor;
      ctx.fillRect(left, top, width, height);

      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 1.25;
      ctx.strokeRect(left + 0.5, top + 0.5, Math.max(1, width - 1), Math.max(1, height - 1));

      // Subtle internal center axes
      const midX = (left + right) / 2;
      const midY = (top + bottom) / 2;
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = strokeColor;
      ctx.globalAlpha = 0.6;
      ctx.beginPath();
      ctx.moveTo(left, midY);
      ctx.lineTo(right, midY);
      ctx.moveTo(midX, top);
      ctx.lineTo(midX, bottom);
      ctx.stroke();
      ctx.restore();

      // Start & end anchor dots
      for (const [px, py] of [
        [g.x1, g.y1],
        [g.x2, g.y2],
      ]) {
        ctx.beginPath();
        ctx.arc(px, py, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = strokeColor;
        ctx.fill();
        ctx.strokeStyle = g.isDark ? '#0f172a' : '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      // Floating metrics pill
      const sign = g.priceDelta >= 0 ? '+' : '-';
      const absDelta = Math.abs(g.priceDelta);
      const absPct = Math.abs(g.pctDelta);
      const deltaFmt =
        absDelta >= 1000
          ? absDelta.toLocaleString('en-IN', { maximumFractionDigits: 2 })
          : absDelta.toFixed(2);
      const line1 = `${sign}${absPct.toFixed(2)}%   ${sign}${g.currencySymbol}${deltaFmt}`;
      const barWord = g.barCount === 1 ? 'bar' : 'bars';
      const dayWord = g.calendarDays === 1 ? 'day' : 'days';
      const line2 = `${g.barCount} ${barWord}  •  ${g.calendarDays} ${dayWord}`;

      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
      const w1 = ctx.measureText(line1).width;
      ctx.font = '500 10px ui-sans-serif, system-ui, -apple-system, sans-serif';
      const w2 = ctx.measureText(line2).width;

      const padX = 10;
      const boxW = Math.max(w1, w2) + padX * 2;
      const boxH = 38;

      let pillX = midX - boxW / 2;
      pillX = Math.max(8, Math.min(mediaSize.width - boxW - 8, pillX));

      let pillY = isPositive ? top - boxH - 8 : bottom + 8;
      if (pillY < 8) pillY = bottom + 8;
      if (pillY + boxH > mediaSize.height - 8) {
        pillY = Math.max(8, top - boxH - 8);
      }

      // Pill background
      drawRoundedRect(ctx, pillX, pillY, boxW, boxH, 6);
      ctx.fillStyle = isPositive
        ? g.isDark
          ? 'rgba(6, 78, 59, 0.94)'
          : 'rgba(5, 150, 105, 0.96)'
        : g.isDark
          ? 'rgba(136, 19, 55, 0.94)'
          : 'rgba(225, 29, 72, 0.96)';
      ctx.fill();

      ctx.strokeStyle = g.isDark ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.28)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Pill text
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffffff';
      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
      ctx.fillText(line1, pillX + boxW / 2, pillY + 13);

      ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
      ctx.font = '500 10px ui-sans-serif, system-ui, -apple-system, sans-serif';
      ctx.fillText(line2, pillX + boxW / 2, pillY + 27);

      ctx.restore();
    });
  }
}

class DeltaMeasurePaneView implements IPrimitivePaneView {
  private rendererImpl: DeltaMeasureRenderer = new DeltaMeasureRenderer(null);

  update(geometry: ComputedMeasureGeometry | null): void {
    this.rendererImpl = new DeltaMeasureRenderer(geometry);
  }

  zOrder(): PrimitivePaneViewZOrder {
    return 'top';
  }

  renderer(): IPrimitivePaneRenderer | null {
    return this.rendererImpl;
  }
}

/**
 * Interactive TradingView Lightweight Charts v5 ISeriesPrimitive that renders a
 * price/return delta measurement box between any two bars (Shift+Drag or Measure Tool).
 */
export class DeltaMeasurePlugin implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdateCb: (() => void) | null = null;
  private state: DeltaMeasureState | null = null;
  private currencySymbol = '₹';
  private isDark = false;
  private readonly paneView = new DeltaMeasurePaneView();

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

  setCurrencySymbol(symbol: string): void {
    if (this.currencySymbol === symbol) return;
    this.currencySymbol = symbol;
    this.updateAllViews();
    this.requestUpdateCb?.();
  }

  setTheme(isDark: boolean): void {
    if (this.isDark === isDark) return;
    this.isDark = isDark;
    this.updateAllViews();
    this.requestUpdateCb?.();
  }

  setMeasurement(next: DeltaMeasureState | null): void {
    this.state = next;
    this.updateAllViews();
    this.requestUpdateCb?.();
  }

  getMeasurement(): DeltaMeasureState | null {
    return this.state;
  }

  clear(): void {
    if (!this.state) return;
    this.state = null;
    this.updateAllViews();
    this.requestUpdateCb?.();
  }

  updateAllViews(): void {
    if (!this.state || !this.chart || !this.series) {
      this.paneView.update(null);
      return;
    }

    const timeScale = this.chart.timeScale();
    const x1 = timeScale.timeToCoordinate(this.state.start.time as Time);
    const x2 = timeScale.timeToCoordinate(this.state.end.time as Time);
    const y1 = this.series.priceToCoordinate(this.state.start.price);
    const y2 = this.series.priceToCoordinate(this.state.end.price);

    if (x1 === null || x2 === null || y1 === null || y2 === null) {
      this.paneView.update(null);
      return;
    }

    const priceDelta = this.state.end.price - this.state.start.price;
    const pctDelta =
      this.state.start.price > 0 ? (priceDelta / this.state.start.price) * 100 : 0;

    this.paneView.update({
      x1,
      y1,
      x2,
      y2,
      priceDelta,
      pctDelta,
      barCount: this.state.barCount,
      calendarDays: this.state.calendarDays,
      currencySymbol: this.currencySymbol,
      isDark: this.isDark,
    });
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.paneView];
  }
}

export function computeBarAndDaySpan(
  bars: ReadonlyArray<{ time: string }>,
  startTime: string,
  endTime: string
): { barCount: number; calendarDays: number } {
  const idx1 = bars.findIndex((b) => b.time === startTime);
  const idx2 = bars.findIndex((b) => b.time === endTime);
  const barCount = idx1 >= 0 && idx2 >= 0 ? Math.abs(idx2 - idx1) : 0;

  const t1 = Date.parse(`${startTime}T00:00:00Z`);
  const t2 = Date.parse(`${endTime}T00:00:00Z`);
  const calendarDays =
    Number.isFinite(t1) && Number.isFinite(t2)
      ? Math.round(Math.abs(t2 - t1) / 86_400_000)
      : 0;

  return { barCount, calendarDays };
}
