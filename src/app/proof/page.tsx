import Link from "next/link";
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
    <a href={href} target="_blank" rel="noreferrer" className={`link ext${mono ? " mono" : ""}`}>
      {children}
    </a>
  );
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
    <>
      <section className="intro">
        <div>
          <h1>
            Audit sheet <span className="dim">· check CorridorQA on Celo Mainnet in 30 seconds.</span>
          </h1>
          <p>Every row links to a block explorer. Nothing here asks you to trust our backend.</p>
          <div className="audit-meta">
            <span>
              <span className={`dot ${treasury ? "dot-live" : ""}`} />
              {treasury ? "Live RPC read" : "Wallet not configured"}
            </span>
            <span className="mono">chain {treasury?.chainId ?? 42220}</span>
            <span className="mono">{checkedAt.slice(0, 19).replace("T", " ")} UTC</span>
          </div>
        </div>
        <div className="intro-actions">
          <Link href="/app" className="btn btn-ghost">
            Mission Control
          </Link>
          <Link href="/app#arena" className="btn btn-primary">
            Run an attack
          </Link>
        </div>
      </section>

      <div className="grid-2">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Onchain identity</h2>
              <div className="sub">Attribution, wallet and contracts</div>
            </div>
            <span className={`badge ${activeTag === expectedTag ? "badge-ok" : ""} mono`}>{activeTag}</span>
          </div>
          <div className="rows">
            <div className="row">
              <span>ERC-8021 tag (active)</span>
              <span className="mono ok-text">{activeTag}</span>
            </div>
            <div className="row">
              <span>codeFromRepo()</span>
              <span className="mono">{expectedTag}</span>
            </div>
            <div className="row">
              <span>Repository</span>
              <Ext href={`https://github.com/${REPO_SLUG}`}>{REPO_SLUG}</Ext>
            </div>
            <div className="row">
              <span>Altana Smart Wallet</span>
              <Ext href={celoscanAddressUrl(walletAddress)}>{short(walletAddress)}</Ext>
            </div>
            <div className="row">
              <span>Altana Explorer</span>
              <Ext href="https://explorer.altana.network/" mono={false}>
                explorer.altana.network
              </Ext>
            </div>
            <div className="row">
              <span>ERC-8004 registry</span>
              <span style={{ display: "inline-flex", gap: 12, flexWrap: "wrap", justifyContent: "flex-end" }}>
                <Ext href="https://8004scan.io/" mono={false}>
                  8004scan.io
                </Ext>
                <Ext href={celoscanAddressUrl(CELO_CONTRACTS.ERC8004_REGISTRY)}>{short(CELO_CONTRACTS.ERC8004_REGISTRY)}</Ext>
              </span>
            </div>
            <div className="row">
              <span>Textile LimitOrderReactor</span>
              <Ext href={celoscanAddressUrl(CELO_CONTRACTS.TEXTILE_REACTOR)}>{short(CELO_CONTRACTS.TEXTILE_REACTOR)}</Ext>
            </div>
            <div className="row">
              <span>Altana KeyStore</span>
              <Ext href={celoscanAddressUrl(CELO_CONTRACTS.ALTANA_KEYSTORE)}>{short(CELO_CONTRACTS.ALTANA_KEYSTORE)}</Ext>
            </div>
            <div className="row">
              <span>USD₮ token</span>
              <Ext href={celoscanAddressUrl(CELO_CONTRACTS.USDT)}>{short(CELO_CONTRACTS.USDT)}</Ext>
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Onchain guardrails</h2>
              <div className="sub">Altana session caps enforced by the wallet, not the model</div>
            </div>
            {store.policy.revoked ? (
              <span className="badge badge-bad">Revoked</span>
            ) : (
              <span className="badge badge-ok">Session active</span>
            )}
          </div>
          <div className="balance">
            <div>
              <div className="balance-label">USD₮ balance</div>
              <div className="balance-value num">
                {treasury ? Number(treasury.usdtBalance).toFixed(2) : "—"}
                <small>USD₮</small>
              </div>
            </div>
            <div>
              <div className="balance-label">CELO balance</div>
              <div className="balance-value num">
                {treasury ? Number(treasury.celoBalance).toFixed(4) : "—"}
                <small>CELO</small>
              </div>
            </div>
          </div>
          <div className="rows">
            <div className="row">
              <span>KeyStore keys registered</span>
              <span className="num">{treasury ? treasury.registeredKeysCount : "—"}</span>
            </div>
            <div className="row">
              <span>Per-mission cap</span>
              <span className="num">${store.policy.maxPerMissionUsdt} USD₮</span>
            </div>
            <div className="row">
              <span>Weekly cap</span>
              <span className="num">
                ${store.policy.spentThisWeekUsdt} <span className="faint">spent of ${store.policy.weeklyCapUsdt}</span>
              </span>
            </div>
            <div className="row">
              <span>Allowed corridors</span>
              <span className="mono">{ACTIVE_CORRIDORS.join(" · ")}</span>
            </div>
            <div className="row">
              <span>usebuy.ai x402 calls</span>
              <span className="num">{ledger.x402Calls.length}</span>
            </div>
            <div className="row">
              <span>Revoke proof</span>
              {revokeTxHash ? (
                <Ext href={celoscanTxUrl(revokeTxHash)}>{short(revokeTxHash, 10, 8)}</Ext>
              ) : (
                <span className="faint">Revoke tx not recorded yet</span>
              )}
            </div>
          </div>
        </section>
      </div>

      <div className="grid-2 section">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Named user</h2>
              <div className="sub">Who this runs for</div>
            </div>
          </div>
          <div className="prose">{namedUser.problemStatement}</div>
          <div className="rows">
            <div className="row">
              <span>Project</span>
              <span>{namedUser.projectName}</span>
            </div>
            <div className="row">
              <span>Builder</span>
              <span>{namedUser.builderHandle}</span>
            </div>
            <div className="row">
              <span>Status</span>
              <span>{namedUser.outcomeStatus}</span>
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Real job done</h2>
              <div className="sub">Latest verified mission and its settlement</div>
            </div>
            {realJob &&
              (realJob.txHash ? (
                <span className="badge badge-ok">Settled</span>
              ) : (
                <span className="badge badge-warn">Awaiting settle</span>
              ))}
          </div>
          {realJob ? (
            <div className="rows">
              <div className="row">
                <span>Mission</span>
                <span>{missionTitle(realJob.missionId)}</span>
              </div>
              <div className="row">
                <span>Tester</span>
                <span>
                  {realJob.testerHandle} <span className="faint mono">{short(realJob.testerWallet, 6, 4)}</span>
                </span>
              </div>
              <div className="row">
                <span>Network</span>
                <span>
                  {realJob.asnOrg ?? "—"} <span className="faint">· {realJob.countryCode ?? "—"}</span>
                </span>
              </div>
              <div className="row">
                <span>Payout</span>
                <span className="num">{realJob.localAmountPaid ?? realJob.corridor}</span>
              </div>
              <div className="row">
                <span>Mainnet tx</span>
                {realJob.txHash ? (
                  <Ext href={celoscanTxUrl(realJob.txHash)}>{short(realJob.txHash, 10, 8)}</Ext>
                ) : (
                  <span className="faint">Not settled yet</span>
                )}
              </div>
            </div>
          ) : (
            <div className="empty">No verified mission yet. Approved submissions appear here with their tx hash.</div>
          )}
        </section>
      </div>

      <section className="panel section">
        <div className="panel-head">
          <div>
            <h2>Ledger</h2>
            <div className="sub">Every submission, blocked attack and mainnet settlement</div>
          </div>
          <div className="tally num">
            <span>
              <b>{subs.length}</b>total
            </span>
            <span>
              <b>{approved.length}</b>approved
            </span>
            <span>
              <b>{blocked.length}</b>blocked
            </span>
            <span>
              <b>{settled.length}</b>settled
            </span>
          </div>
        </div>

        {subs.length === 0 ? (
          <div className="empty">
            No submissions yet. Run a scenario in <Link href="/app#arena" className="link">Mission Control</Link>.
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Time (UTC)</th>
                  <th>Mission</th>
                  <th>Tester</th>
                  <th>Network</th>
                  <th>Corridor</th>
                  <th>Verdict</th>
                  <th>Altana policy</th>
                  <th>Settlement</th>
                </tr>
              </thead>
              <tbody>
                {subs.map((s) => (
                  <tr key={s.id}>
                    <td className="mono faint">{s.createdAt.slice(5, 19).replace("T", " ")}</td>
                    <td className="mono">{s.missionId}</td>
                    <td>{s.testerHandle}</td>
                    <td className="muted">
                      {s.asnOrg ?? "—"}
                      {s.countryCode ? <span className="faint"> · {s.countryCode}</span> : null}
                    </td>
                    <td className="mono">{s.corridor}</td>
                    <td>
                      <span className={`badge mono ${s.verdict.approved ? "badge-ok" : "badge-bad"}`}>{s.verdict.decision}</span>
                    </td>
                    <td>
                      <span className={`badge mono ${s.policyAllowed ? "badge-ok" : "badge-bad"}`}>{s.policyCode}</span>
                    </td>
                    <td>
                      {s.txHash ? (
                        <Ext href={celoscanTxUrl(s.txHash)}>{short(s.txHash, 10, 6)}</Ext>
                      ) : s.verdict.approved && s.policyAllowed ? (
                        <span className="warn-text">Preview · {s.localAmountPaid?.split(" (")[0] ?? s.corridor}</span>
                      ) : (
                        <span className="faint">Blocked</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
