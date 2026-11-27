"use client";

import { STATUS_LABEL, shortAddr, timeAgo, type CheckItem } from "../model";
import { IconChevron, IconExternal } from "../icons";
import { PhoneShot } from "./PhoneShot";
import { CopyButton, MarketChip, StatusIcon, StepIcon, testerUrl } from "./ui";

const age = (a: string) => (a === "now" ? "just now" : `${a} ago`);

export function CheckDetail({ item, onBack }: { item: CheckItem; onBack: () => void }) {
  return (
    <div className="view view-detail">
      <nav className="crumbs" aria-label="Breadcrumb">
        <button type="button" onClick={onBack}>
          Inbox
        </button>
        <IconChevron size={12} />
        <span>
          <MarketChip market={item.market} /> {item.market.city}
        </span>
      </nav>

      <header className="detail-head">
        <div>
          <h1>{item.title}</h1>
          <div className={`detail-sub tone-${item.status}`}>
            <span className="dot" />
            {STATUS_LABEL[item.status]}
            <span className="muted">
              · {age(item.ago ?? timeAgo(item.createdAt))} by {item.testerHandle}
            </span>
          </div>
        </div>
        <div className="detail-actions">
          <CopyButton text={() => testerUrl(item.missionId)} label="Copy tester link" className="btn btn-quiet" />
          {item.explorerUrl && (
            <a className="btn btn-quiet" href={item.explorerUrl} target="_blank" rel="noreferrer">
              Verify on CeloScan <IconExternal size={13} />
            </a>
          )}
          {item.ripioUrl && (item.status === "paid" || item.status === "ready") && (
            <a className="btn btn-quiet" href={item.ripioUrl} target="_blank" rel="noreferrer">
              Open Ripio <IconExternal size={13} />
            </a>
          )}
        </div>
      </header>

      <div className="detail-grid">
        <div className="detail-main">
          <div className="finding">
            <StatusIcon status={item.status} size={18} />
            <div>
              <h2>{item.headline}</h2>
              {item.shot && <p className="finding-observed">{item.observed}</p>}
              <p className="finding-verdict">{item.verdictLine}</p>
            </div>
          </div>

          {item.shot ? (
            <div className="evidence">
              <PhoneShot kind={item.shot} />
            </div>
          ) : (
            <div className="evidence evidence-card">
              <div className="ev-label">Tester&apos;s note</div>
              <blockquote>{item.observed}</blockquote>
              <div className="ev-meta">
                <span>
                  One-time code <b className="mono">{item.code}</b>
                </span>
                <span>
                  Wallet <b className="mono">{shortAddr(item.testerWallet)}</b>
                </span>
              </div>
            </div>
          )}
        </div>

        <aside className="detail-side">
          <h3>This check</h3>
          <dl className="kv">
            <div>
              <dt>Market</dt>
              <dd>
                {item.market.city}, {item.market.code}
              </dd>
            </div>
            <div>
              <dt>Reward</dt>
              <dd className="num">
                ${item.rewardUsdt} → {item.localAmount} {item.market.symbol}
              </dd>
            </div>
            <div>
              <dt>Policy</dt>
              <dd className={item.policyOk ? "" : "tone-bad"}>{item.policyLine}</dd>
            </div>
            <div>
              <dt>Attribution</dt>
              <dd className="mono">celo_15daba53aafd</dd>
            </div>
          </dl>

          <h3>Agent steps</h3>
          <ol className="steps">
            {item.steps.map((s, i) => (
              <li key={i} className={`step step-${s.state}`}>
                <span className="step-n">{s.state === "fail" || s.state === "warn" ? <StepIcon state={s.state} /> : i + 1}</span>
                <span className="step-label">{s.label}</span>
              </li>
            ))}
          </ol>
        </aside>
      </div>
    </div>
  );
}
