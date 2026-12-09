import React, { Component, type ErrorInfo, type ReactNode } from "react";
import ReactDOM from "react-dom/client";
import App from "./App";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("[React ErrorBoundary caught error]:", error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{
          padding: "32px",
          color: "#fff",
          backgroundColor: "#1c1c1e",
          height: "100vh",
          boxSizing: "border-box",
          fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif"
        }}>
          <h2 style={{ color: "#ff453a", margin: "0 0 16px 0" }}>⚠️ 前端渲染发生异常</h2>
          <p style={{ color: "#8e8e93", fontSize: "14px", margin: "0 0 12px 0" }}>
            喵桃捕获到了页面错误，请主人查看错误信息喵～
          </p>
          <pre style={{
            background: "#2c2c2e",
            padding: "16px",
            borderRadius: "8px",
            color: "#ff9f0a",
            whiteSpace: "pre-wrap",
            wordBreak: "break-all",
            fontSize: "13px"
          }}>
            {this.state.error?.stack || this.state.error?.message || String(this.state.error)}
          </pre>
          <button
            style={{
              marginTop: "16px",
              padding: "8px 16px",
              backgroundColor: "#ff8200",
              color: "#fff",
              border: "none",
              borderRadius: "6px",
              cursor: "pointer",
              fontWeight: 600
            }}
            onClick={() => window.location.reload()}
          >
            重新载入
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

window.addEventListener("error", (e) => {
  console.error("[Global Error]:", e.message, e.filename, e.lineno, e.colno, e.error);
});

window.addEventListener("unhandledrejection", (e) => {
  console.error("[Unhandled Promise Rejection]:", e.reason);
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
