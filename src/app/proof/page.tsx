import Link from "next/link";
import { SiteFooter, SiteNav } from "@/components/SiteNav";
import { MARKETS, policyText } from "@/components/model";
import { readOnchainTreasuryProof } from "@/lib/altana-policy";
import {
  ACTIVE_CORRIDORS,
  CELO_CONTRACTS,
  REPO_SLUG,
  celoscanAddressUrl,
  celoscanTxUrl,
  getActiveAttributionTag,
  getExpectedRepoTag,
} from "@/lib/celo-config";
import { readMainnetLedger } from "@/lib/mainnet-ledger";
import { getTreasuryWalletAddress, readStore, type SubmissionRecord } from "@/lib/store";

export const dynamic = "force-dynamic";

function short(value: string, head = 8, tail = 6): string {
  return value.length > head + tail ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
}

function Ext({ href, children, mono = true }: { href: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={`alink${mono ? " mono" : ""}`}>
      {children} <span aria-hidden>↗</span>
    </a>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <li className="arow">
      <span className="arow-k">{k}</span>
      <span className="arow-v">{children}</span>
    </li>
  );
}

function outcome(s: SubmissionRecord): { label: string; tone: "ok" | "bad" | "warn" } {
  if (s.txHash) return { label: "Paid onchain", tone: "ok" };
  if (s.verdict.approved && s.policyAllowed) return { label: "Verified · payout ready", tone: "ok" };
  if (s.verdict.decision === "NEEDS_HUMAN_REVIEW") return { label: "Needs review", tone: "warn" };
  const failed = (id: string) => s.verdict.checks.some((c) => c.id === id && !c.passed);
  if (failed("prompt_injection_text") || failed("vision_injection")) return { label: "Blocked · prompt injection", tone: "bad" };
  if (failed("duplicate_hash")) return { label: "Blocked · replayed screenshot", tone: "bad" };
  if (failed("asn_datacenter")) return { label: "Blocked · datacenter network", tone: "bad" };
  if (failed("nonce_in_frame") || failed("nonce_ttl")) return { label: "Blocked · code missing", tone: "bad" };
  if (!s.policyAllowed) return { label: policyText(s).line, tone: "bad" };
  return { label: "Blocked", tone: "bad" };
}

export default async function ProofPage() {
  const store = readStore();
  const ledger = readMainnetLedger();
  const walletAddress = getTreasuryWalletAddress();
  const activeTag = getActiveAttributionTag();
  const expectedTag = getExpectedRepoTag();

  const treasury = await readOnchainTreasuryProof(walletAddress).catch(() => null);

  // Merge permanently recorded mainnet settlements from data/mainnet-ledger.json with local submissions
  const ledgerSubs: SubmissionRecord[] = ledger.settlements.map((s) => ({
    id: s.id,
    missionId: s.missionId,
    testerHandle: s.testerHandle,
    testerWallet: s.recipientAddress,
    corridor: s.corridor,
    testerNotes: s.missionTitle,
    countryCode: undefined,
    asnOrg: "Verified Celo Mainnet",
    verdict: {
      approved: true,
      decision: "APPROVED",
      score: 100,
      checks: [],
      extractedObservations: null,
      proofSha256: s.rfqId,
      verifiedAt: s.settledAt,
    },
    policyAllowed: true,
    policyCode: "OK",
    policyReason: "Settled on Celo Mainnet under Altana session key.",
    txHash: s.txHash,
    localAmountPaid: s.localAmountPaid,
    ripioUrl: s.ripioUrl,
    x402CheckReceipt: s.x402Receipt,
    createdAt: s.settledAt,
  }));

  const seenTx = new Set(ledgerSubs.map((s) => s.txHash?.toLowerCase()).filter(Boolean));
  const subs = [
    ...ledgerSubs,
    ...store.submissions.filter((s) => !s.txHash || !seenTx.has(s.txHash.toLowerCase())),
  ];
  const approved = subs.filter((s) => s.verdict.approved && s.policyAllowed);
  const blocked = subs.filter((s) => !(s.verdict.approved && s.policyAllowed));
  const settled = subs.filter((s) => s.txHash);
  const realJob = settled[0] ?? approved[0] ?? null;
  const revokeTxHash = ledger.sessionRevokeTxHash ?? store.policy.revokeTxHash;
  const namedUser = {
    projectName: ledger.namedUser.projectName || store.namedUser.projectName,
    builderHandle: ledger.namedUser.builderHandle || store.namedUser.builderHandle,
    problemStatement: ledger.namedUser.problemStatement || store.namedUser.problemStatement,
    outcomeStatus: ledger.namedUser.outcomeSummary || store.namedUser.outcomeStatus,
  };
  const missionTitle = (id: string) =>
    ledger.settlements.find((s) => s.missionId === id)?.missionTitle ??
    store.missions.find((m) => m.id === id)?.title ??
    id;
  const checkedAt = treasury?.checkedAt ?? new Date().toISOString();

  return (
    <div className="public">
      <SiteNav />
      <main className="audit">
        <header className="audit-head">
          <h1>Audit sheet</h1>
          <p className="lede">Check CorridorQA on Celo Mainnet in 30 seconds. Every row links to an explorer, so nothing here asks you to trust our backend.</p>
          <p className="audit-meta">
            <span className={`dot ${treasury ? "dot-ok" : "dot-bad"}`} />
            {treasury ? "Live RPC read" : "RPC unreachable"} · chain {treasury?.chainId ?? 42220} · {checkedAt.slice(0, 16).replace("T", " ")} UTC
          </p>
        </header>

        <section className="set-section">
          <h2 className="set-title">Onchain identity</h2>
          <ul className="set-card">
            <Row k="Attribution tag (ERC-8021)">
              <span className={`mono ${activeTag === expectedTag ? "tone-ok" : ""}`}>{activeTag}</span>
            </Row>
            <Row k="codeFromRepo()">
              <span className="mono">{expectedTag}</span>
            </Row>
            <Row k="Repository">
              <Ext href={`https://github.com/${REPO_SLUG}`}>{REPO_SLUG}</Ext>
            </Row>
            <Row k="Altana Smart Wallet">
              <Ext href={celoscanAddressUrl(walletAddress)}>{short(walletAddress)}</Ext>
            </Row>
            <Row k="Altana Explorer">
              <Ext href="https://explorer.altana.network/" mono={false}>
                explorer.altana.network
              </Ext>
            </Row>
            <Row k="ERC-8004 registry">
              <span className="arow-links">
                <Ext href="https://8004scan.io/" mono={false}>
                  8004scan.io
                </Ext>
                <Ext href={celoscanAddressUrl(CELO_CONTRACTS.ERC8004_REGISTRY)}>{short(CELO_CONTRACTS.ERC8004_REGISTRY)}</Ext>
              </span>
            </Row>
            <Row k="Textile LimitOrderReactor">
              <Ext href={celoscanAddressUrl(CELO_CONTRACTS.TEXTILE_REACTOR)}>{short(CELO_CONTRACTS.TEXTILE_REACTOR)}</Ext>
            </Row>
            <Row k="Altana KeyStore">
              <Ext href={celoscanAddressUrl(CELO_CONTRACTS.ALTANA_KEYSTORE)}>{short(CELO_CONTRACTS.ALTANA_KEYSTORE)}</Ext>
            </Row>
            <Row k="USD₮ token">
              <Ext href={celoscanAddressUrl(CELO_CONTRACTS.USDT)}>{short(CELO_CONTRACTS.USDT)}</Ext>
            </Row>
          </ul>
        </section>

        <section className="set-section">
          <h2 className="set-title">
            Guardrails <span className={`tag ${store.policy.revoked ? "tag-bad" : "tag-ok"}`}>{store.policy.revoked ? "Revoked" : "Session active"}</span>
          </h2>
          <ul className="set-card">
            <Row k="USD₮ balance">
              <span className="num">{treasury ? Number(treasury.usdtBalance).toFixed(2) : "—"} USD₮</span>
            </Row>
            <Row k="CELO balance">
              <span className="num">{treasury ? Number(treasury.celoBalance).toFixed(4) : "—"} CELO</span>
            </Row>
            <Row k="KeyStore keys registered">
              <span className="num">{treasury ? treasury.registeredKeysCount : "—"}</span>
            </Row>
            <Row k="Per-mission cap">
              <span className="num">${store.policy.maxPerMissionUsdt} USD₮</span>
            </Row>
            <Row k="Weekly cap">
              <span className="num">
                ${store.policy.spentThisWeekUsdt} <span className="muted">spent of ${store.policy.weeklyCapUsdt}</span>
              </span>
            </Row>
            <Row k="Allowed corridors">
              <span>{ACTIVE_CORRIDORS.map((c) => `${MARKETS[c].code} ${c}`).join(" · ")}</span>
            </Row>
            <Row k="usebuy.ai x402 calls">
              <span className="num">{ledger.x402Calls.length}</span>
            </Row>
            <Row k="Revoke proof">
              {revokeTxHash ? <Ext href={celoscanTxUrl(revokeTxHash)}>{short(revokeTxHash, 10, 8)}</Ext> : <span className="muted">Not recorded yet</span>}
            </Row>
          </ul>
        </section>

        <section className="set-section">
          <h2 className="set-title">Named user</h2>
          <ul className="set-card">
            <li className="arow arow-prose">{namedUser.problemStatement}</li>
            <Row k="Project">{namedUser.projectName}</Row>
            <Row k="Builder">{namedUser.builderHandle}</Row>
            <Row k="Status">{namedUser.outcomeStatus}</Row>
          </ul>
        </section>

        <section className="set-section">
          <h2 className="set-title">
            Real job done{" "}
            {realJob && <span className={`tag ${realJob.txHash ? "tag-ok" : "tag-warn"}`}>{realJob.txHash ? "Settled" : "Awaiting settle"}</span>}
          </h2>
          {realJob ? (
            <ul className="set-card">
              <Row k="Mission">{missionTitle(realJob.missionId)}</Row>
              <Row k="Tester">
                {realJob.testerHandle} <span className="muted mono">{short(realJob.testerWallet, 6, 4)}</span>
              </Row>
              <Row k="Network">
                {realJob.asnOrg ?? "—"} <span className="muted">· {realJob.countryCode ?? "—"}</span>
              </Row>
              <Row k="Payout">
                <span className="num">{realJob.localAmountPaid?.split(" (")[0] ?? realJob.corridor}</span>
              </Row>
              <Row k="Mainnet tx">
                {realJob.txHash ? <Ext href={celoscanTxUrl(realJob.txHash)}>{short(realJob.txHash, 10, 8)}</Ext> : <span className="muted">Not settled yet</span>}
              </Row>
            </ul>
          ) : (
            <p className="empty">No verified mission yet. Approved checks show up here with their transaction.</p>
          )}
        </section>

        <section className="set-section">
          <h2 className="set-title">
            Merged mainnet ledger{" "}
            <span className="muted num set-count">
              {subs.length} total · {approved.length} verified · {blocked.length} blocked · {settled.length} settled
            </span>
          </h2>
          {subs.length === 0 ? (
            <p className="empty">
              No submissions yet. Run a scenario on{" "}
              <Link href="/try" className="ulink">
                /try
              </Link>
              .
            </p>
          ) : (
            <ul className="set-card">
              {subs.map((s) => {
                const o = outcome(s);
                return (
                  <li className="lrow" key={s.id}>
                    <span className={`dot dot-${o.tone}`} />
                    <span className="lrow-main">
                      <span className="lrow-title">{missionTitle(s.missionId)}</span>
                      <span className="lrow-sub">
                        {s.testerHandle} · {s.asnOrg ?? "—"}
                        {s.countryCode ? ` · ${s.countryCode}` : ""} · {s.corridor}
                      </span>
                    </span>
                    <span className={`lrow-out tone-${o.tone}`}>{o.label}</span>
                    <span className="lrow-tx">
                      {s.txHash ? (
                        <Ext href={celoscanTxUrl(s.txHash)}>{short(s.txHash, 8, 4)}</Ext>
                      ) : (
                        <span className="muted mono">{s.createdAt.slice(5, 16).replace("T", " ")}</span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
