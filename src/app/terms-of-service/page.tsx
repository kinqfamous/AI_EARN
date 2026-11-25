import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import styles from '../privacy-policy/privacy.module.css';

export const metadata: Metadata = {
  title: 'Terms of Service | AI EARN',
  description: 'Terms for creating an AI EARN account and using AI chat, Diamonds, subscriptions, referrals, withdrawals, games and staking.',
  alternates: { canonical: '/terms-of-service' },
};

export default function TermsOfServicePage() {
  return <div className={styles.page}>
    <header className={styles.header}>
      <Link className={styles.brand} href="/"><Image src="/branding/ai-earn-logo.png" width={38} height={38} alt=""/>AI EARN</Link>
      <Link className={styles.home} href="/">Back to home</Link>
    </header>
    <main className={styles.content}>
      <h1>Terms of Service</h1>
      <p className={styles.intro}>These terms describe the rules for using AI EARN. Feature availability, prices, reward rules and transaction conditions can change; review the current terms shown in the app before taking part.</p>

      <section><h2>1. Accounts and authentication</h2>
        <p>You must provide accurate registration information, protect your sign-in credentials and keep control of your account. Email registration requires the verification steps shown in the app. If Google sign-in is offered, it uses Google to authenticate your identity and remains subject to Google’s terms. AI EARN sign-in does not create, control or delete your Google account.</p>
        <p>Do not share your password, verification codes, private keys or wallet recovery phrases. You are responsible for activity carried out through your account, subject to applicable law and AI EARN’s account security procedures.</p>
      </section>

      <section><h2>2. Eligibility and acceptable use</h2>
        <p>Use AI EARN only where your use is permitted by applicable law and you are legally capable of accepting these terms. The platform’s current interface may apply additional account, email verification, subscription or feature-specific eligibility requirements.</p>
        <p>Provide accurate information and use the service for lawful purposes. Do not submit another person’s private or confidential information without permission, or use the service to create or share sexually explicit, pornographic, abusive or otherwise inappropriate material. Respect other people’s privacy and rights.</p>
      </section>

      <section><h2>3. AI-generated content</h2>
        <p>AI responses are generated automatically and can be incomplete, inaccurate, outdated or unsuitable for your circumstances. They are for general informational use and are not professional, medical, legal, financial or investment advice. Check important information independently and use your own judgment before acting. Do not rely on an AI response as the only basis for a consequential decision.</p>
      </section>

      <section><h2>4. Diamonds and rewards</h2>
        <p>Diamonds are platform reward units recorded in AI EARN’s accounting system. They are not a bank balance, deposit, security or guaranteed cash equivalent. Earning depends on eligible activity, account status, applicable limits and the rules displayed for the relevant feature. Reward amounts and eligibility are not guaranteed.</p>
        <p>Diamonds may be used in available platform features. Redemption for USDC is available only when enabled and subject to the current rate, minimums, limits, fees, verification, review and successful settlement shown in the app. Displayed estimates are not guaranteed payout offers. Diamonds reserved for a pending transaction are not available for other use.</p>
      </section>

      <section><h2>5. Subscriptions and payments</h2>
        <p>Plan prices, benefits, chat limits, reward limits and eligibility are shown in the app and may vary by plan or promotion. Paid subscriptions are activated after the applicable payment is verified. The current implementation records a subscription period of 30 days from activation; access and benefits depend on its recorded status and expiry. Subscription purchases do not guarantee a particular amount of earnings.</p>
        <p>Payments may use supported Solana USDC flows displayed at checkout. Follow the payment instructions and send the exact amount to the specified address before the displayed expiry. Blockchain transfers may be irreversible. A submitted transaction is not treated as paid until the required verification is complete. Refunds are not automatic; any available correction or refund follows the applicable review process and displayed rules. No recurring renewal is described by the current purchase flow.</p>
      </section>

      <section><h2>6. Withdrawals</h2>
        <p>Withdrawals may be unavailable or disabled. When enabled, the app shows the current eligibility conditions, conversion rate, minimum and daily limits, fee, destination requirements and expected processing notice before submission. A request reserves Diamonds and may require staff review and blockchain verification. The net amount is not final until the transfer is verified. Processing can be delayed by review, network conditions, reconciliation or service availability. Do not submit a request unless you control the destination wallet.</p>
      </section>

      <section><h2>7. Referrals</h2>
        <p>Referral rewards apply to qualifying direct referrals and eligible activity under the rules shown in the app. The current referral feature describes a 10% commission on eligible direct-referral chat Diamonds. Commissions can be fractional, carry forward and settle under the platform’s UTC schedule; whole Diamonds become claimable only after settlement and account eligibility checks. Referral limits can depend on an active plan. Do not create or use accounts to manipulate attribution, eligibility or rewards.</p>
      </section>

      <section><h2>8. Games and staking</h2>
        <p>Games, prediction activities, Diamond Flip and staking are optional and may be disabled, limited or subject to separate in-app terms. Outcomes can result in loss of some or all Diamonds committed to an activity. Liquidity and staking values can change, returns are not guaranteed, and funds may remain committed during game settlement or an unstaking cooldown. The app’s applicable rules explain the activity’s fees, settlement and withdrawal timing; read them before participating.</p>
        <p>Participation is at your own risk. Nothing about a game, stake, reward or Diamond balance is a promise of profit or investment return.</p>
      </section>

      <section><h2>9. Abuse and enforcement</h2>
        <p>Do not use bots, scripts, multiple accounts or other methods to evade limits, create ineligible rewards, manipulate referrals or games, exploit errors, interfere with service operation or bypass account restrictions. Do not commit fraud, impersonate another person, violate privacy, or misuse payment or withdrawal flows.</p>
        <p>AI EARN may investigate suspected violations and restrict features, suspend or block an account, or terminate access where platform rules or applicable law allow. Staff actions use the platform’s access controls and review processes. Restrictions may also be required to protect users, investigate an error or resolve a financial operation.</p>
      </section>

      <section><h2>10. Voluntary account deletion</h2>
        <p>You may submit an account deletion request in Settings when the request feature is enabled. Eligible withdrawals and outstanding deposits, withdrawals, staking, game settlements, referral commissions and other obligations must be resolved before final closure. A request does not immediately close the account, cancel a pending transaction or guarantee a particular processing date.</p>
        <p>Under the approved voluntary-deletion rule, the final account review burns all remaining available Diamonds after you acknowledge the amount and an authorized Super Admin confirms the balance and that financial blockers are clear. This burn has no withdrawal fee and transfers no Diamonds to another account or pool. A balance below the minimum withdrawal threshold may still be burned. The current implementation of the request flow does not yet complete removal of the Supabase sign-in identity or associated personal data; check the <Link href="/privacy-policy">Privacy Policy</Link> and contact support for account closure and deletion requests. Deleting an AI EARN account does not delete a Google account or remove public blockchain records.</p>
      </section>

      <section><h2>11. Service availability and changes</h2>
        <p>AI EARN’s features depend on application, database, AI-provider, email and blockchain services. A feature may be interrupted, unavailable, changed or discontinued for maintenance, security, operational, legal or other reasons. Planned features are not promises of delivery. Changes to reward rules, feature availability or displayed transaction conditions apply as communicated in the app, subject to applicable law and any rights that cannot be limited by these terms.</p>
      </section>

      <section><h2>12. Contact and related policy</h2>
        <p>For support about these terms or your account, email <a href="mailto:aiearnchat@gmail.com">aiearnchat@gmail.com</a>. The <Link href="/privacy-policy">Privacy Policy</Link> explains how account and service information is handled.</p>
      </section>
    </main>
  </div>;
}
