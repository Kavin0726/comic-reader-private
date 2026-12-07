declare module 'plotly.js-dist-min' {
  export interface PlotlyTrace {
    x: (number | string)[];
    y: number[];
    type?: 'scatter' | 'bar' | 'heatmap';
    mode?: string;
    name?: string;
    z?: number[][];
    line?: Record<string, unknown>;
  }
  const Plotly: {
    react(
      root: HTMLElement,
      data: PlotlyTrace[] | Record<string, unknown>[],
      layout?: Record<string, unknown>,
      config?: Record<string, unknown>
    ): Promise<void>;
    purge(root: HTMLElement): void;
  };
  export default Plotly;
}
