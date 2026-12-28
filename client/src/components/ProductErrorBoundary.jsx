import { Component } from "react";

export default class ProductErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, errorMessage: "" };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      errorMessage: error?.message ? String(error.message) : "Unexpected render error"
    };
  }

  componentDidCatch(error, info) {
    console.error("[ProductErrorBoundary] ProductDetailPage render error:", error, info);
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: "" });
    }
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <main
        className="main"
        style={{ padding: "32px 16px", maxWidth: 520, margin: "0 auto" }}
        data-testid="pdp-error-boundary"
      >
        <div
          style={{
            background: "var(--surface, #16171d)",
            border: "1px solid var(--border, #2a2a32)",
            borderRadius: 12,
            padding: 20,
            display: "flex",
            flexDirection: "column",
            gap: 12
          }}
        >
          <strong style={{ fontSize: 16 }}>Unable to display this product</strong>
          <p style={{ margin: 0, fontSize: 13, opacity: 0.78 }}>
            Something went wrong while rendering this page. You can go back to the storefront or
            try loading it again.
          </p>
          <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
            {this.props.onBack && (
              <button type="button" className="btn-small" onClick={this.props.onBack}>
                Back to Store
              </button>
            )}
            <button
              type="button"
              className="btn-small"
              onClick={() => this.setState({ hasError: false, errorMessage: "" })}
            >
              Retry
            </button>
          </div>
        </div>
      </main>
    );
  }
}
