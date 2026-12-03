import { SiteFooter, SiteNav } from "@/components/SiteNav";
import { MARKETS } from "@/components/model";
import { readOnchainTreasuryProof } from "@/lib/altana-policy";
import {
  ACTIVE_CORRIDORS,
  CELO_CONTRACTS,
  REPO_SLUG,
  celoscanAddressUrl,
  celoscanTxUrl,
  getActiveAttributionTag,
} from "@/lib/celo-config";
import { getExpectedRepoTag } from "@/lib/celo-attribution";
import { getConfiguredTreasuryWalletAddress } from "@/lib/mainnet-ledger-core";
import { readCommittedMainnetLedger } from "@/lib/mainnet-ledger-static";
import { mergeSettlementProofs, readProductPayoutProofs } from "@/lib/public-proof";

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

export default async function ProofPage() {
  const ledger = readCommittedMainnetLedger();
  const walletAddress = getConfiguredTreasuryWalletAddress(ledger);
  const activeTag = getActiveAttributionTag();
  const expectedTag = getExpectedRepoTag();

  const [treasury, product] = await Promise.all([
    readOnchainTreasuryProof(walletAddress).catch(() => null),
    readProductPayoutProofs(),
  ]);

  const { namedUser, sessionRevokeTxHash: revokeTxHash } = ledger;
  const settlements = mergeSettlementProofs(ledger.settlements, product.payouts);
  const realJob = settlements[0];
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const spentThisWeek = settlements.reduce(
    (spent, settlement) => Date.parse(settlement.settledAt) >= weekAgo ? spent + Number(settlement.usdtSpent) : spent,
    0,
  );
  const checkedAt = treasury?.checkedAt ?? new Date().toISOString();

  return (
    <div className="page">
      <SiteNav />
      <main className="audit">
        <header className="audit-head">
          <p className="hero-eyebrow">Onchain proof</p>
          <h1>Audit sheet</h1>
          <p className="lede">Check CorridorQA on Celo Mainnet in 30 seconds. Every row links to an explorer, so nothing here asks you to trust our backend.</p>
          <p className="audit-meta">
            <span className={treasury ? "tone-ok" : "tone-bad"}>{treasury ? "✓ Live RPC read" : "✕ RPC unreachable"}</span> · chain{" "}
            <span className="num">{treasury?.chainId ?? 42220}</span> · <span className="num">{checkedAt.slice(0, 16).replace("T", " ")}</span> UTC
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
            Guardrails {revokeTxHash && <span className="tag tag-bad">Revoke recorded</span>}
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
            <Row k="Default per-mission cap">
              <span className="num">$2.00 USD₮</span>
            </Row>
            <Row k="Default weekly cap">
              <span className="num">$10.00 USD₮</span>
            </Row>
            <Row k="Settled in the last 7 days">
              <span className="num">${spentThisWeek.toFixed(2)} USD₮</span>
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
            <Row k="Status">{namedUser.outcomeSummary}</Row>
          </ul>
        </section>

        <section className="set-section">
          <h2 className="set-title">
            Real job done{" "}
            {realJob && <span className="tag tag-ok">Settled</span>}
          </h2>
          {realJob ? (
            <ul className="set-card">
              <Row k="Mission">{realJob.missionTitle ?? "Product payout"}</Row>
              {realJob.testerHandle || realJob.recipientAddress ? (
                <Row k="Tester">
                  {realJob.testerHandle ?? "Tester"}{" "}
                  {realJob.recipientAddress && <span className="muted mono">{short(realJob.recipientAddress, 6, 4)}</span>}
                </Row>
              ) : null}
              <Row k="Payout">
                <span className="num">{realJob.localAmountPaid ?? `${realJob.usdtSpent} USD₮`}</span>
              </Row>
              <Row k="Mainnet tx">
                <Ext href={celoscanTxUrl(realJob.txHash)}>{short(realJob.txHash, 10, 8)}</Ext>
              </Row>
            </ul>
          ) : product.error ? (
            <p className="empty">Product payouts could not be loaded.</p>
          ) : (
            <p className="empty">No mainnet settlements recorded yet.</p>
          )}
        </section>

        <section className="set-section">
          <h2 className="set-title">
            Mainnet ledger <span className="muted num set-count">{settlements.length} settled</span>
          </h2>
          {product.error && <p className="empty">Product payouts could not be loaded.</p>}
          {settlements.length === 0 ? (
            !product.error && <p className="empty">Settlements will appear here with their transaction links.</p>
          ) : (
            <ul className="set-card">
              {settlements.map((settlement) => (
                <li className="lrow" key={settlement.id}>
                  <span className="stepmark stepmark-ok" aria-hidden>✓</span>
                  <span className="lrow-main">
                    <span className="lrow-title">{settlement.missionTitle ?? "Product payout"}</span>
                    <span className="lrow-sub">
                      {settlement.testerHandle ? `${settlement.testerHandle} · ${settlement.corridor}` : settlement.corridor}
                    </span>
                  </span>
                  <span className="lrow-out tone-ok">Paid onchain</span>
                  <span className="lrow-tx">
                    <Ext href={celoscanTxUrl(settlement.txHash)}>{short(settlement.txHash, 8, 4)}</Ext>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
