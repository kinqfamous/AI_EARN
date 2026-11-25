import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import styles from './privacy.module.css';

export const metadata: Metadata = {
  title: 'Privacy Policy | AI EARN',
  description: 'How AI EARN handles account, chat, rewards and transaction data, and how to make a privacy request.',
  alternates: { canonical: '/privacy-policy' },
};

export default function PrivacyPolicyPage() {
  return <div className={styles.page}>
    <header className={styles.header}>
      <Link className={styles.brand} href="/">
        <Image src="/branding/ai-earn-logo.png" width={38} height={38} alt=""/>
        AI EARN
      </Link>
      <nav style={{ display: 'flex', gap: 16 }} aria-label="Legal and site navigation"><Link className={styles.home} href="/terms-of-service">Terms of Service</Link><Link className={styles.home} href="/">Back to home</Link></nav>
    </header>
    <main className={styles.content}>
      <h1>Privacy Policy</h1>
      <p className={styles.intro}>This policy explains how AI EARN handles information when you visit the site, create an account, use AI chat or participate in rewards and other features.</p>

      <section>
        <h2>Accounts and service activity</h2>
        <p>We collect your email address, chosen username, account identifier, sign-in and verification information, preferences and records of terms you accept. Supabase Auth processes your password when you use email sign-in. We use these records to manage accounts, verify email addresses, recover access and help protect accounts.</p>
        <p>We record service activity, including authenticated activity events, timestamps and technical information used for security and diagnostics. We use this information to operate the service, investigate abuse, enforce account restrictions and resolve support issues. We also receive messages and other details you choose to provide to support.</p>
      </section>

      <section id="google-authentication">
        <h2>Google Authentication</h2>
        <p>If Google sign-in is available and you choose it, AI EARN requests the Google <code>openid</code>, <code>email</code> and <code>profile</code> permissions. Google provides a stable account identifier, email address, email verification status and basic profile information such as your name and profile photo when available. These permissions cover basic identity information. AI EARN does not request access to Gmail, Drive or your contacts.</p>
        <p>We use Google identity data to verify your sign-in, link the sign-in method to the matching account where supported, and set up a new account when needed. Supabase Auth processes and stores the linked identity and profile metadata with your AI EARN account. Your browser can store session information so you can remain signed in. Google identity data serves account access and account security. We do not use it as AI chat input or for advertising.</p>
        <p>Linked identity information can remain with your AI EARN account while the sign-in method is linked. To request removal of the Google association or deletion of Google identity information held by AI EARN, contact us using the privacy request instructions below. You can also remove AI EARN’s access in your Google Account settings. Revoking access in Google does not erase information AI EARN already received. Closing your AI EARN account leaves your Google Account in place.</p>
      </section>

      <section>
        <h2>AI conversations</h2>
        <p>We store conversation titles, messages, responses and related timestamps for saved chat history. AI EARN sends your prompt and recent conversation context to Google Gemini to generate a response. Avoid sharing passwords, wallet recovery phrases or sensitive information in chat. You can delete saved conversations from your history. This does not reverse processing that already took place through the AI provider or erase separate reward records.</p>
      </section>

      <section>
        <h2>Diamonds, referrals, subscriptions and games</h2>
        <p>We record Diamond balances, reward activity, ledger entries, membership benefits, referral relationships, commissions, game entries and results, promotional claims, and staking and unstaking activity. We use these records to calculate and settle rewards, administer benefits, reconcile balances, and investigate errors or abuse. Task and community campaign submissions can include the links or proof you provide for review.</p>
        <p>Leaderboards and game results can display information such as a username or masked display name, rank, and reward or game results. Public payout displays can include transaction details and may display a name according to payout visibility settings.</p>
      </section>

      <section>
        <h2>Payments and withdrawals</h2>
        <p>For Solana USDC payments and withdrawals, we handle wallet and token account addresses, transaction signatures, amounts, dates, review status and any evidence you submit for manual review. We use them to verify, reconcile and settle payments and payouts. Records published to the Solana blockchain are public and cannot be removed by AI EARN.</p>
      </section>

      <section>
        <h2>Cookies, browser storage and email</h2>
        <p>We use a theme cookie and browser storage for preferences, sign-in sessions, cached account information and the recovery of requests such as withdrawals or game actions. Clearing site data can sign you out or reset local preferences. It does not delete server records.</p>
        <p>We use your email address for account and service communications. Where you subscribe to marketing email, you can unsubscribe through the email link or your available account settings.</p>
      </section>

      <section>
        <h2>Service providers and safeguards</h2>
        <p>AI EARN uses Supabase for authentication and database services, Netlify for hosting, Cloudflare Turnstile for bot checks, Google Gemini for AI responses, Resend for email delivery, and Helius and Solana infrastructure for blockchain transaction processing. These services receive information relevant to the functions they provide. We may also disclose information when required by applicable law.</p>
        <p>We use HTTPS, account and role checks, database access controls, and bot checks to help protect information. Staff actions involving sensitive operations can require additional verification and are subject to audit controls. We keep information as needed to provide features, resolve disputes, reconcile transactions, protect the service or comply with applicable law.</p>
      </section>

      <section id="account-deletion">
        <h2>Account and data deletion</h2>
        <p>To request account closure or deletion of specific personal data, email <a href="mailto:aiearnchat@gmail.com?subject=Privacy%20request">aiearnchat@gmail.com</a> from your account address if possible. Identify what you want deleted. We may ask you to verify ownership before acting on a request. Never send your password, verification codes or wallet recovery phrase.</p>
        <p>Permanent closure ends access to account benefits, including subscriptions and future referral commissions. Pending deposits, withdrawals, staking, game settlements, referral commissions and other financial obligations must be resolved before closure. Timing depends on the account and any outstanding settlement or verification.</p>
        <p>You can submit an account deletion request in Settings after reviewing your available Diamond balance and its current USDC equivalent. You may withdraw eligible Diamonds and resolve outstanding obligations while the request awaits review. A Super Admin reviews the final balance and outstanding obligations before approving the burn. Approval burns the full remaining available balance, including balances below the withdrawal minimum, with no withdrawal fee and no transfer to another account or pool. You must acknowledge the displayed amount. If the balance changes before approval, the request cannot be approved against the stale amount.</p>
        <p>Submitting a request does not immediately close the account. Requests with pending financial obligations wait until those items are resolved. The current implementation records the approved Diamond burn; permanent removal of the sign-in identity and associated personal information is not yet complete through Settings. For account closure or a personal-data deletion request, contact <a href="mailto:aiearnchat@gmail.com?subject=Privacy%20request">aiearnchat@gmail.com</a>. We may ask you to verify ownership. Never send your password, verification codes or wallet recovery phrase.</p>
        <p>Deletion requests can cover your AI EARN sign-in identity and Google association, profile, conversations, preferences and other personal information. Some transaction, accounting, security or audit records may need to be kept for reconciliation, fraud prevention, disputes or applicable legal requirements. Public blockchain records remain available independently of AI EARN.</p>
      </section>

      <section>
        <h2>Privacy rights</h2>
        <p>Depending on the law that applies to you, you may have rights to access, correct or delete your personal information, receive a copy, restrict or object to processing, or withdraw consent where processing relies on it. You may also have the right to complain to your data protection authority. To make a request or ask how your information is handled, use the contact above.</p>
      </section>
    </main>
  </div>;
}
