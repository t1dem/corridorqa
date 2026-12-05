import type { Metadata } from "next";
import Link from "next/link";
import { CONTACT_URL, LegalPage } from "../_legal/LegalPage";

export const metadata: Metadata = { title: "Privacy · CorridorQA" };

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy policy">
      <h2>What we collect</h2>
      <ul>
        <li>Your name, email and profile picture from the account you sign in with.</li>
        <li>
          What you fill in. Testers: country, phone model and system, carrier, payment methods and languages. Clients:
          project name and link, and a contact handle.
        </li>
        <li>Wallet addresses you link or give for payments, and the payments made to and from them.</li>
        <li>Screen recordings and step notes testers upload.</li>
        <li>
          The country your connection comes from, when you take a check. We use it to confirm you’re in the check’s
          country.
        </li>
        <li>Your Telegram chat, if you connect Telegram for alerts.</li>
      </ul>

      <h2>Who sees it</h2>
      <ul>
        <li>The client who posted a check sees the recording, notes and payment address of the tester who did it.</li>
        <li>Testers see the details of the checks they can take.</li>
        <li>
          Services we run on: Firebase (sign-in), Convex (database and file storage), Cloudflare (hosting), Google’s
          Gemini API (checks the recordings), Altana and Textile (send payments), and Telegram if you connect it.
        </li>
      </ul>
      <p>We don’t sell your data, show ads or use analytics trackers.</p>

      <h2>The blockchain is public</h2>
      <p>
        Deposits, payments and withdrawals happen on Celo. Anyone can see the wallet addresses and amounts, and nobody,
        us included, can delete them.
      </p>

      <h2>Stored in your browser</h2>
      <p>
        Your sign-in session, your theme and whether you were signed in last time. We don’t use advertising cookies.
      </p>

      <h2>How long we keep it</h2>
      <p>
        We keep your data while your account exists. To get a copy or have your account and recordings deleted, ask us
        through the contact below. Records of payments may be kept as long as the law requires.
      </p>

      <h2>Contact</h2>
      <p>
        Write to us through <a href={CONTACT_URL} target="_blank" rel="noreferrer">our GitHub issues</a>. Don’t post
        personal data there; ask for a private channel and we’ll reply. The rules for using the service are in
        the <Link href="/terms">terms of use</Link>.
      </p>
    </LegalPage>
  );
}
