"use client";

import { STATUS_LABEL, STATUS_ORDER, timeAgo, type CheckItem, type Market } from "../model";
import { MarketChip, StatusIcon } from "./ui";

function StepBar({ item }: { item: CheckItem }) {
  return (
    <span className="stepbar" aria-hidden>
      {item.steps.map((s, i) => (
        <i key={i} className={`sb-${s.state}`} />
      ))}
    </span>
  );
}

export function Inbox({
  checks,
  marketFilter,
  onClearFilter,
  onOpen,
  loading,
  emptyHint,
}: {
  checks: CheckItem[];
  marketFilter?: Market;
  onClearFilter: () => void;
  onOpen: (id: string) => void;
  loading: boolean;
  emptyHint: React.ReactNode;
}) {
  const visible = marketFilter ? checks.filter((c) => c.market.code === marketFilter.code) : checks;

  return (
    <div className="view">
      <header className="view-head">
        <h1>Inbox</h1>
        {marketFilter && (
          <button type="button" className="filter-pill" onClick={onClearFilter}>
            <MarketChip market={marketFilter} />
            {marketFilter.city}
            <span aria-hidden>×</span>
          </button>
        )}
      </header>

      {loading && checks.length === 0 ? (
        <div className="skel-list">
          {[0, 1, 2].map((i) => (
            <div className="skel-row" key={i}>
              <span className="skeleton" style={{ width: 16, height: 16, borderRadius: 99 }} />
              <span className="skeleton" style={{ width: `${46 - i * 8}%` }} />
            </div>
          ))}
        </div>
      ) : visible.length === 0 ? (
        <div className="empty">{emptyHint}</div>
      ) : (
        STATUS_ORDER.map((status) => {
          const group = visible.filter((c) => c.status === status);
          if (group.length === 0) return null;
          return (
            <section className="group" key={status}>
              <h2 className="group-title">
                {STATUS_LABEL[status]} <span>{group.length}</span>
              </h2>
              <ul className="rows-list">
                {group.map((c) => (
                  <li key={c.id}>
                    <button type="button" className="irow" onClick={() => onOpen(c.id)}>
                      <span className="irow-icon">
                        <StatusIcon status={c.status} />
                      </span>
                      <span className="irow-main">
                        <span className="irow-title">{c.title}</span>
                        <span className="irow-meta">
                          <MarketChip market={c.market} />
                          <span className="irow-city">{c.market.city}</span>
                          <span className="sep">·</span>
                          <span className="irow-head">{c.headline}</span>
                        </span>
                      </span>
                      <StepBar item={c} />
                      {c.status === "review" ? (
                        <span className="btn btn-blue btn-sm irow-cta">Review</span>
                      ) : (
                        <span className={`irow-amt${c.status === "paid" ? "" : " dim"}`}>
                          {c.status === "blocked" ? "Not paid" : `${c.localAmount} ${c.market.symbol}`}
                        </span>
                      )}
                      <span className="irow-time">{c.ago ?? timeAgo(c.createdAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      )}
    </div>
  );
}
