import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

export interface PluginErrorBoundaryProps {
  slotName: string;
  resetKey?: string;
  onReset?: () => void;
  children: ReactNode;
}

interface PluginErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * Isolates runtime rendering errors within an individual plugin slot or route view
 * so a faulty plugin view never crashes the whole NexCore shell.
 */
export class PluginErrorBoundary extends Component<
  PluginErrorBoundaryProps,
  PluginErrorBoundaryState
> {
  public override state: PluginErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  public static getDerivedStateFromError(error: Error): PluginErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'خطأ غير متوقع في تشغيل الوحدة',
    };
  }

  public override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error captured cleanly inside boundary state for isolated retry UI.
  }

  public override componentDidUpdate(prevProps: PluginErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, errorMessage: '' });
    this.props.onReset?.();
  };

  public override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          data-plugin-error-boundary={this.props.slotName}
          className="mx-auto my-8 max-w-lg rounded-[var(--radius-dialog)] border border-[var(--tone-danger-border)] bg-[var(--surface-base)] p-6 text-center shadow-[var(--elevation-sm)]"
        >
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]">
            <AlertTriangle className="h-5 w-5" aria-hidden="true" />
          </div>
          <h3 className="text-sm font-bold text-[var(--ink-primary)]">
            تعذّر عرض وحدة ({this.props.slotName}) مؤقتاً
          </h3>
          <p className="mt-1.5 text-xs text-[var(--ink-secondary)]">
            تم عزل الخطأ لحماية باقي شاشات النظام. يمكنك إعادة المحاولة أو الانتقال لشاشة أخرى.
          </p>
          {this.state.errorMessage ? (
            <p className="mt-2 rounded-[var(--radius-control)] bg-[var(--surface-subtle)] px-3 py-1.5 text-[11px] text-[var(--ink-secondary)]">
              {this.state.errorMessage}
            </p>
          ) : null}
          <button
            type="button"
            onClick={this.handleRetry}
            className="mt-4 inline-flex min-h-[var(--control-height)] items-center gap-1.5 rounded-[var(--radius-control)] bg-[var(--ink-primary)] px-4 py-2 text-xs font-bold text-[var(--ink-on-accent)] hover:opacity-90"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>إعادة المحاولة</span>
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
