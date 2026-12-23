import { Component, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

/** Keeps a failed effect catalog query from taking down the page around it. */
export class CatalogBoundary extends Component<
  { children: ReactNode; message?: string },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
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
