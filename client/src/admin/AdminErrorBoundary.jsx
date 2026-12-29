import { Component } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

/**
 * Flat monochrome ErrorBoundary for the BirrDrop Admin workspace & modals.
 * Ensures an unexpected render error displays a clean recovery panel instead of a black screen.
 */
export default class AdminErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, errorMessage: "" };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      errorMessage: error?.message || String(error || "Unexpected render error")
    };
  }

  componentDidCatch(error, info) {
    console.error("[AdminErrorBoundary]", error, info?.componentStack || "");
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: "" });
    }
  }

  handleReset = () => {
    this.setState({ hasError: false, errorMessage: "" });
    this.props.onReset?.();
  };

  render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <div className="adm-error-boundary" role="alert" data-testid="admin-error-boundary">
        <div className="adm-error-card">
          <div className="adm-error-head">
            <AlertTriangle size={18} strokeWidth={2} aria-hidden="true" />
            <h3>{this.props.title || "Something went wrong"}</h3>
          </div>
          <p className="adm-error-msg">{this.state.errorMessage}</p>
          <div className="adm-error-actions">
            <button
              type="button"
              className="btn-small adm-btn-primary"
              onClick={this.handleReset}
              data-testid="admin-error-retry"
            >
              Try again
            </button>
            <button
              type="button"
              className="btn-small"
              onClick={() => window.location.reload()}
              data-testid="admin-error-reload"
            >
              <RefreshCw size={12} aria-hidden="true" />
              <span>Reload</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
