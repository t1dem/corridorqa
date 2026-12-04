import type { Metadata } from "next";
import Link from "next/link";
import { CONTACT_URL, LegalPage } from "../_legal/LegalPage";

export const metadata: Metadata = { title: "Terms · CorridorQA" };

export default function TermsPage() {
  return (
    <LegalPage title="Terms of use">
      <h2>What CorridorQA does</h2>
      <p>
        Clients post checks: a short list of steps on their own website or app, a country and a reward. Testers in that
        country do the steps on their own phone and record the screen. An agent checks the recording, and the client or
        the agent approves it. The tester is then paid in a local stablecoin on the Celo blockchain.
      </p>

      <h2>Accounts</h2>
      <ul>
        <li>You sign in with Google, GitHub or an email and password. One account per person.</li>
        <li>You keep the keys to your own wallets. We never ask for them and can’t recover them.</li>
        <li>We can suspend an account that cheats testers or clients, fakes recordings or abuses the service.</li>
      </ul>

      <h2>For clients</h2>
      <ul>
        <li>
          Only post checks of websites and apps you own or have permission to test. A check must not ask testers to pay
          with their own money, share personal data, or do anything illegal where they live.
        </li>
        <li>
          You add money by sending USD₮ on Celo from the wallet you linked. Money from another wallet or another chain
          can’t be matched to your account. Your balance is not a bank deposit and earns no interest.
        </li>
        <li>
          Publishing a check holds its reward from your balance. If nobody records it, the hold comes back. A reward
          that has been paid to a tester can’t be returned, because payments on Celo are final.
        </li>
        <li>
          You can withdraw your available balance, from $1, to the wallet you linked. We send withdrawals by hand.
        </li>
        <li>Testers’ recordings and notes are shown to you. Use them only to fix and improve your product.</li>
      </ul>

      <h2>For testers</h2>
      <ul>
        <li>Record only the steps the check asks for. Don’t show passwords, card numbers or other people’s data.</li>
        <li>
          Recordings must be your own, made on your phone for that check. Edited, replayed or reused recordings and
          text that tries to instruct the agent are rejected, and the account can be suspended.
        </li>
        <li>
          The client sets the reward. You’re paid in the local stablecoin for your country, converted from USD₮ at the
          rate quoted when the payment is sent.
        </li>
        <li>
          Payments go to the wallet address you give. We can’t reverse a payment sent to a wrong address.
        </li>
        <li>You do checks as an independent person, not as an employee. Taxes on what you earn are yours to handle.</li>
      </ul>

      <h2>Stablecoins and the blockchain</h2>
      <p>
        Payments use USD₮ and local stablecoins issued by third parties and run on Celo. A stablecoin can lose its peg,
        and the network or the currency exchange can be slow or unavailable. We don’t control them and are not
        responsible for their failures.
      </p>

      <h2>No warranty</h2>
      <p>
        The service is provided as it is. To the extent the law allows, we are not liable for indirect losses, lost
        profits, or losses caused by blockchains, stablecoin issuers, exchanges or your wallet.
      </p>

      <h2>Changes</h2>
      <p>
        We may change these terms. The new version is posted here with a new date. How we handle your data is described
        in the <Link href="/privacy">privacy policy</Link>.
      </p>

      <h2>Contact</h2>
      <p>
        Questions go to <a href={CONTACT_URL} target="_blank" rel="noreferrer">our GitHub issues</a>.
      </p>
    </LegalPage>
  );
}
