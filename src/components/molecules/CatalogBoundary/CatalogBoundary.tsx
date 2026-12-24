import { Component, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

interface CatalogBoundaryProps {
  children: ReactNode;
  message?: string;
  /** A new value clears a failure without remounting children that still work. */
  resetKey?: string;
  onFailed?: () => void;
}

interface CatalogBoundaryState {
  failed: boolean;
  resetKey: string | undefined;
}

/** Keeps a failed effect catalog query from taking down the page around it. */
export class CatalogBoundary extends Component<CatalogBoundaryProps, CatalogBoundaryState> {
  state: CatalogBoundaryState = { failed: false, resetKey: this.props.resetKey };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  static getDerivedStateFromProps(
    { resetKey }: CatalogBoundaryProps,
    state: CatalogBoundaryState,
  ): CatalogBoundaryState | null {
    return resetKey === state.resetKey ? null : { failed: false, resetKey };
  }
  componentDidCatch() {
    this.props.onFailed?.();
  }
  render() {
    return this.state.failed ? (
      <p role="alert" className="rounded-lg border p-3 text-sm text-muted-foreground">
        {this.props.message ??
          "Community effects are unavailable. Built-in tools still work."}{" "}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => this.setState({ failed: false })}
        >
          Retry
        </Button>
      </p>
    ) : (
      this.props.children
    );
  }
}
