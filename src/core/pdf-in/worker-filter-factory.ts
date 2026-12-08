/** No-op SVG filter factory for PDF.js inside environments without a DOM document (Web Workers). */
export class WorkerFilterFactory {
  public addFilter(): string {
    return "none";
  }
  public addHCMFilter(): string {
    return "none";
  }
  public addAlphaFilter(): string {
    return "none";
  }
  public addLuminosityFilter(): string {
    return "none";
  }
  public addKnockoutFilter(): string {
    return "none";
  }
  public addHighlightHCMFilter(): string {
    return "none";
  }
  public addSelectionHCMFilter(): string {
    return "none";
  }
  public addSelectionFilter(): string {
    return "none";
  }
  public destroy(): void {
    // Nothing to release.
  }
}
