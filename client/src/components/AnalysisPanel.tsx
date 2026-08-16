import { useEffect, useMemo, useRef } from "react";

import type {
  AnalysisResult,
  AnalysisSummary,
} from "../types/analysis";
import {
  getAnalysisPanelStatus,
  getAnalysisTypeLabel,
  getHistoryTitle,
  toAnalysisPresentation,
  type AnalysisPanelState,
} from "../lib/analysisPresentation";
import { SafeMarkdown } from "./SafeMarkdown";
import "./AnalysisPanel.css";

export type AnalysisPanelProps = {
  state: AnalysisPanelState;
  analysis: AnalysisResult | null;
  errorMessage: string;
  recentAnalyses: AnalysisSummary[];
  historyLoading: boolean;
  historyError: string;
  selectedAnalysisId: string | null;
  onSelectAnalysis: (analysisId: string) => void;
  onRefreshHistory: () => void;
};

function formatTimestamp(value: string) {
  const timestamp = new Date(value);

  return Number.isNaN(timestamp.getTime())
    ? "Unknown time"
    : timestamp.toLocaleString();
}

export default function AnalysisPanel({
  state,
  analysis,
  errorMessage,
  recentAnalyses,
  historyLoading,
  historyError,
  selectedAnalysisId,
  onSelectAnalysis,
  onRefreshHistory,
}: AnalysisPanelProps) {
  const status = getAnalysisPanelStatus(state);
  const presentation = useMemo(
    () => analysis ? toAnalysisPresentation(analysis) : null,
    [analysis],
  );
  const resultHeadingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (presentation) {
      resultHeadingRef.current?.focus();
    }
  }, [presentation?.id]);

  return (
    <section
      className="analysis-panel"
      aria-labelledby="analysis-panel-heading"
      aria-busy={state === "analyzing" || state === "researching"}
    >
      <div className="analysis-panel-heading">
        <div>
          <p className="eyebrow">Terra intelligence</p>
          <h2 id="analysis-panel-heading">Deep analysis</h2>
        </div>
        <span className={`analysis-state analysis-state-${state}`}>
          {status.label}
        </span>
      </div>

      <p className="analysis-state-detail" role="status" aria-live="polite">
        {status.detail}
      </p>

      {errorMessage && (
        <div className="analysis-error" role="alert">
          {errorMessage}
        </div>
      )}

      <div className="analysis-history" aria-labelledby="analysis-history-heading">
        <div className="analysis-subheading">
          <h3 id="analysis-history-heading">Recent analyses</h3>
          <button
            className="secondary-button compact-button"
            type="button"
            onClick={onRefreshHistory}
            disabled={historyLoading}
          >
            {historyLoading ? "Loading…" : "Refresh"}
          </button>
        </div>

        {historyError && (
          <p className="analysis-history-error" role="status">
            {historyError}
          </p>
        )}

        {!historyLoading && recentAnalyses.length === 0 ? (
          <p className="empty-message">No saved analyses yet.</p>
        ) : (
          <ul className="analysis-history-list">
            {recentAnalyses.map((item) => {
              const isLoading = selectedAnalysisId === item.analysisId;
              const canOpen = item.status === "succeeded";

              return (
                <li key={item.analysisId}>
                  <button
                    className="analysis-history-button"
                    type="button"
                    onClick={() => onSelectAnalysis(item.analysisId)}
                    disabled={!canOpen || selectedAnalysisId !== null}
                    aria-current={analysis?.id === item.analysisId ? "true" : undefined}
                    aria-label={`Open ${getHistoryTitle(item)}`}
                  >
                    <span className="analysis-history-title">
                      {isLoading ? "Opening…" : getHistoryTitle(item)}
                    </span>
                    <span className="analysis-history-meta">
                      {getAnalysisTypeLabel(item.analysisType)} · {formatTimestamp(item.createdAt)}
                    </span>
                    <span className="analysis-history-badges">
                      <span>{item.status}</span>
                      <span>{item.usedWeb ? "Web research" : "Local"}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {presentation ? (
        <article className="analysis-result" aria-labelledby="analysis-result-heading">
          <header className="analysis-result-header">
            <div>
              <p className="eyebrow">
                {presentation.fitnessCoachMode
                  ? `Fitness Coach · ${presentation.fitnessCoachMode}`
                  : presentation.usedWeb
                    ? "Verified web research"
                    : "Local EricOS analysis"}
              </p>
              <h3
                id="analysis-result-heading"
                ref={resultHeadingRef}
                tabIndex={-1}
              >
                {presentation.displayTitle}
              </h3>
              <p className="analysis-completed-at">
                Completed {formatTimestamp(presentation.createdAt)}
              </p>
            </div>
            <span className="analysis-confidence">
              Confidence: {presentation.confidenceLabel}
            </span>
          </header>

          <section className="analysis-summary" aria-labelledby="analysis-summary-heading">
            <h4 id="analysis-summary-heading">Summary</h4>
            <p>{presentation.spokenSummary}</p>
          </section>

          <section className="analysis-answer" aria-labelledby="analysis-answer-heading">
            <h4 id="analysis-answer-heading">Full analysis</h4>
            <SafeMarkdown markdown={presentation.answerMarkdown} />
          </section>

          {presentation.keyFindings.length > 0 && (
            <section className="analysis-section" aria-labelledby="analysis-findings-heading">
              <h4 id="analysis-findings-heading">Key findings</h4>
              <ul>
                {presentation.keyFindings.map((finding, index) => (
                  <li key={`finding-${index}`}>{finding}</li>
                ))}
              </ul>
            </section>
          )}

          {presentation.recommendations.length > 0 && (
            <section className="analysis-section" aria-labelledby="analysis-recommendations-heading">
              <h4 id="analysis-recommendations-heading">Recommendations</h4>
              <ol>
                {presentation.recommendations.map((recommendation, index) => (
                  <li key={`recommendation-${index}`}>
                    <strong>{recommendation.action}</strong>
                    <p>{recommendation.rationale}</p>
                  </li>
                ))}
              </ol>
            </section>
          )}

          {presentation.assumptions.length > 0 && (
            <section className="analysis-section analysis-assumptions" aria-labelledby="analysis-assumptions-heading">
              <h4 id="analysis-assumptions-heading">Assumptions</h4>
              <ul>
                {presentation.assumptions.map((assumption, index) => (
                  <li key={`assumption-${index}`}>{assumption}</li>
                ))}
              </ul>
            </section>
          )}

          {presentation.usedWeb && presentation.sources.length > 0 && (
            <section className="analysis-sources" aria-labelledby="analysis-sources-heading">
              <h4 id="analysis-sources-heading">Sources</h4>
              <ul>
                {presentation.sources.map((source) => (
                  <li key={source.url}>
                    <a
                      href={source.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <span>{source.title}</span>
                      <small>{source.hostname}</small>
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </article>
      ) : (
        <div className="analysis-empty">
          <p>Select a saved analysis or ask Luna for a substantial analysis.</p>
        </div>
      )}
    </section>
  );
}
