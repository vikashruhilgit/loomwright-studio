// A part of the window that broke while it was drawn (D312): without this React takes the whole window away, and a blank one
// can't be left. The page says so in the band's place and look, with Try again; going to another page clears it too. A part
// the window can do without (a title's count, a sidebar group) is only left out. Either way the failure is kept (D240).
import { Component } from "react";
import type { ReactNode } from "react";
import { FailureLine } from "../components/Failure/Failure";
import { keepFailure } from "../components/Failure/failure-log";
import { type FailureReport, safeWords } from "../components/Failure/failure-model";
import { WarnGlyph } from "../components/Glyph";
import "../components/Toast/Toast.css";

export const PAGE_BROKE = "This page stopped working.";

interface Props {
  /** Another value draws the part anew: the address, so leaving a broken page is always possible. */
  readonly at: string;
  /** Drawn in its place. Absent: the band with Try again. */
  readonly instead?: ReactNode;
  readonly children: ReactNode;
}

interface State {
  readonly report: FailureReport | null;
  readonly at: string;
}

/** The error's own name as a code; its words stay on this screen. */
function reportOf(error: unknown): FailureReport {
  const { name, message } = error instanceof Error ? error : { name: "", message: "" };
  return { action: "Show the page", happened: "no", at: new Date().toISOString(), code: /^[A-Z][A-Za-z]{0,39}$/.test(name) ? name.replace(/(?<=[a-z])[A-Z]/g, "_$&").toLowerCase() : "error", ...(message === "" ? {} : { said: safeWords(message) }) };
}

export class ScreenBoundary extends Component<Props, State> {
  override state: State = { report: null, at: this.props.at };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { report: reportOf(error) };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.at === state.at ? null : { report: null, at: props.at };
  }

  override componentDidCatch(error: unknown): void {
    keepFailure(this.state.report ?? reportOf(error));
  }

  override render(): ReactNode {
    const { report } = this.state;
    if (report === null) return this.props.children;
    if (this.props.instead !== undefined) return this.props.instead;
    return (
      <div className="band band-danger band-answered" role="alert" data-testid="page-broke">
        <WarnGlyph className="band-glyph" />
        <FailureLine report={report}>
          <span>{PAGE_BROKE}</span>
        </FailureLine>
        <button type="button" className="toast-band-action" onClick={() => this.setState({ report: null })}>
          Try again
        </button>
      </div>
    );
  }
}
