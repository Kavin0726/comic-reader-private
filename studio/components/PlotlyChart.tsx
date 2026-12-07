import Plotly from 'plotly.js-dist-min';
import { useEffect, useRef } from 'react';

interface PlotlyChartProps {
  readonly traces: Record<string, unknown>[];
  readonly title: string;
  readonly xLabel?: string;
  readonly yLabel?: string;
  readonly height?: number;
}

export function PlotlyChart({
  traces,
  title,
  xLabel = 'Epoch',
  yLabel = 'Value',
  height = 250
}: PlotlyChartProps) {
  const elRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = elRef.current;
    if (!node) return;
    void Plotly.react(
      node,
      traces,
      {
        title: { text: title, font: { size: 12, color: '#94a3b8' } },
        paper_bgcolor: 'transparent',
        plot_bgcolor: 'transparent',
        font: { color: '#94a3b8', size: 10 },
        margin: { l: 45, r: 16, t: 32, b: 36 },
        xaxis: { title: xLabel, gridcolor: '#27303f' },
        yaxis: { title: yLabel, gridcolor: '#27303f' },
        legend: { orientation: 'h', y: -0.25 }
      },
      { responsive: true, displaylogo: false }
    );

    return () => {
      Plotly.purge(node);
    };
  }, [traces, title, xLabel, yLabel]);

  return <div ref={elRef} style={{ width: '100%', height: `${height}px` }} />;
}
