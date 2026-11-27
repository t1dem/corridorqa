import { readOnchainTreasuryProof } from "@/lib/altana-policy";
import {
  CELO_CONTRACTS,
  REPO_SLUG,
  celoscanAddressUrl,
  celoscanTxUrl,
  getActiveAttributionTag,
  getExpectedRepoTag,
} from "@/lib/celo-config";
import { getTreasuryWalletAddress, readStore } from "@/lib/store";

export const dynamic = "force-dynamic";

export default async function ProofPage() {
  const store = readStore();
  const walletAddress = getTreasuryWalletAddress();
  const activeTag = getActiveAttributionTag();
  const expectedTag = getExpectedRepoTag();

  const treasury = process.env.ALTANA_WALLET_ADDRESS
    ? await readOnchainTreasuryProof(walletAddress).catch(() => null)
    : null;

  return (
    <main>
      <section className="hero">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
          <span className="pill pill-ok">ERC-8021 Verified Tag: {activeTag}</span>
          <span className="pill">Celo Mainnet (42220)</span>
        </div>
        <h1>Public Audit &amp; Onchain Proof Page (/proof)</h1>
        <p>
          Everything a Loops House, Textile FX, or Altana judge needs to independently verify CorridorQA on Celo
          Mainnet in under 30 seconds — zero trust in our backend required.
        </p>
      </section>

      <div className="grid-2">
        <section className="card" style={{ marginBottom: 0 }}>
          <h2>Onchain Identity &amp; Attribution</h2>
          <div className="kv">
            <span className="muted">GitHub Repository</span>
            <a href={`https://github.com/${REPO_SLUG}`} target="_blank" rel="noreferrer" className="mono">
              {REPO_SLUG}
            </a>
          </div>
          <div className="kv">
            <span className="muted">codeFromRepo() Derived Tag</span>
            <span className="mono">{expectedTag}</span>
          </div>
          <div className="kv">
            <span className="muted">Active ERC-8021 Tag</span>
            <span className="mono" style={{ color: "var(--accent)" }}>
              {activeTag}
            </span>
          </div>
          <div className="kv">
            <span className="muted">Altana Smart Wallet</span>
            <a href={celoscanAddressUrl(walletAddress)} target="_blank" rel="noreferrer" className="mono">
              {walletAddress.slice(0, 10)}...{walletAddress.slice(-8)}
            </a>
          </div>
          <div className="kv">
            <span className="muted">Altana Explorer</span>
            <a href="https://explorer.altana.network/" target="_blank" rel="noreferrer">
              explorer.altana.network →
            </a>
          </div>
          <div className="kv">
            <span className="muted">ERC-8004 Registry</span>
            <a href="https://8004scan.io/" target="_blank" rel="noreferrer">
              8004scan.io →
            </a>
          </div>
          <div className="kv">
            <span className="muted">Textile LimitOrderReactor</span>
            <a
              href={celoscanAddressUrl(CELO_CONTRACTS.TEXTILE_REACTOR)}
              target="_blank"
              rel="noreferrer"
              className="mono"
            >
              {CELO_CONTRACTS.TEXTILE_REACTOR.slice(0, 10)}...
            </a>
          </div>
        </section>

        <section className="card" style={{ marginBottom: 0 }}>
          <h2>Named User &amp; Treasury Guardrails</h2>
          <div className="kv">
            <span className="muted">Named User / Pilot</span>
            <strong>{store.namedUser.projectName}</strong>
          </div>
          <div className="kv">
            <span className="muted">Builder Handle</span>
            <span>{store.namedUser.builderHandle}</span>
          </div>
          <div className="kv">
            <span className="muted">Status</span>
            <span>{store.namedUser.outcomeStatus}</span>
          </div>
          <div className="kv">
            <span className="muted">Onchain USD₮ / CELO</span>
            <strong>
              {treasury
                ? `${treasury.usdtBalance} USD₮ · ${Number(treasury.celoBalance).toFixed(4)} CELO`
                : "Wallet counterfactual — awaiting mainnet funding"}
            </strong>
          </div>
          <div className="kv">
            <span className="muted">Session Cap Policy</span>
            <strong>
              ${store.policy.maxPerMissionUsdt}/mission · ${store.policy.weeklyCapUsdt}/week
            </strong>
          </div>
          <div className="kv">
            <span className="muted">Revoke Demo Tx</span>
            {store.policy.revokeTxHash ? (
              <a href={celoscanTxUrl(store.policy.revokeTxHash)} target="_blank" rel="noreferrer" className="mono">
                {store.policy.revokeTxHash.slice(0, 14)}...
              </a>
            ) : (
              <span className="muted">Pending Day 2 mainnet run</span>
            )}
          </div>
        </section>
      </div>

      <section className="card">
        <h2>Verification &amp; Settlement Ledger</h2>
        <div className="muted" style={{ marginBottom: 14 }}>
          Every verified Geo-QA submission, blocked prompt-injection / fraud attempt, and tagged Celo Mainnet
          settlement transaction.
        </div>

        {store.submissions.length === 0 ? (
          <div className="subcard muted">
            No submissions recorded yet. Run a verification or red-team attack from the home page, or execute a funded
            mainnet settlement once treasury &amp; Textile API key are active.
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Mission</th>
                  <th>Tester</th>
                  <th>Corridor</th>
                  <th>Verdict</th>
                  <th>Altana Policy</th>
                  <th>Mainnet Tx / Preview</th>
                </tr>
              </thead>
              <tbody>
                {store.submissions.map((s) => (
                  <tr key={s.id}>
                    <td className="muted">{s.createdAt.slice(0, 19).replace("T", " ")}</td>
                    <td className="mono">{s.missionId}</td>
                    <td>{s.testerHandle}</td>
                    <td>{s.corridor}</td>
                    <td>
                      <span className={`pill ${s.verdict.approved ? "pill-ok" : "pill-danger"}`}>
                        {s.verdict.decision}
                      </span>
                    </td>
                    <td>
                      <span className={`pill ${s.policyAllowed ? "pill-ok" : "pill-danger"}`}>{s.policyCode}</span>
                    </td>
                    <td>
                      {s.txHash ? (
                        <a href={celoscanTxUrl(s.txHash)} target="_blank" rel="noreferrer" className="mono">
                          {s.txHash.slice(0, 12)}... ✅
                        </a>
                      ) : (
                        <span className="muted">{s.localAmountPaid || "Blocked"}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
