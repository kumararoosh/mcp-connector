import { PhaseState, ConnectorPhase } from "../types.js";

/**
 * Tracks mirrored request outcomes to decide when to cut over from the
 * agent phase to the generated connector.
 */
export class ConfidenceTracker {
  private state: PhaseState;

  constructor(
    private threshold: number,
    private minimumSamples: number
  ) {
    this.state = {
      current: "agent",
      successfulMirrors: 0,
      totalMirrors: 0,
      generatedConnectorPath: null,
      lastFailureReason: null,
    };
  }

  get phase(): ConnectorPhase {
    return this.state.current;
  }

  get snapshot(): Readonly<PhaseState> {
    return { ...this.state };
  }

  setGeneratedConnector(path: string): void {
    this.state.generatedConnectorPath = path;
  }

  /** Record one mirrored comparison. Returns true if we should cut over. */
  recordMirror(matched: boolean): boolean {
    this.state.totalMirrors++;
    if (matched) {
      this.state.successfulMirrors++;
    } else {
      this.state.lastFailureReason = "mirror mismatch";
    }
    return this.shouldCutover();
  }

  private shouldCutover(): boolean {
    if (this.state.current !== "agent") return false;
    if (!this.state.generatedConnectorPath) return false;
    if (this.state.totalMirrors < this.minimumSamples) return false;
    const ratio = this.state.successfulMirrors / this.state.totalMirrors;
    return ratio >= this.threshold;
  }

  cutover(): void {
    this.state.current = "generated";
    console.log(
      `[mcp-connector] Cutting over to generated connector ` +
        `(${this.state.successfulMirrors}/${this.state.totalMirrors} mirrors matched)`
    );
  }

  fallback(reason: string): void {
    this.state.current = "fallback";
    this.state.lastFailureReason = reason;
    // Reset mirror counts so we re-learn
    this.state.successfulMirrors = 0;
    this.state.totalMirrors = 0;
    console.warn(`[mcp-connector] Falling back to agent: ${reason}`);
  }

  resumeAgent(): void {
    this.state.current = "agent";
    this.state.generatedConnectorPath = null;
  }
}
