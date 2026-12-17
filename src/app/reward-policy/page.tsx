import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import styles from '../privacy-policy/privacy.module.css';

export const metadata: Metadata = {
  title: 'Reward Policy | AI EARN',
  description: 'How AI EARN chat rewards, membership entitlements, referrals, campaigns, games and withdrawals work.',
  alternates: { canonical: '/reward-policy' },
};

export default function RewardPolicyPage() {
  return <div className={styles.page}>
    <header className={styles.header}>
      <Link className={styles.brand} href="/"><Image src="/branding/ai-earn-logo.png" width={38} height={38} alt=""/>AI EARN</Link>
      <Link className={styles.home} href="/">Back to home</Link>
    </header>
    <main className={styles.content}>
      <h1>Reward Policy</h1>
      <p className={styles.intro}>Version 1.0 · Effective December 17, 2026. This policy explains how AI EARN rewards are earned, recorded, reviewed and redeemed. Reward amounts, open activities and withdrawal settings can change; the current terms shown for each feature apply when you participate.</p>

      <section><h2>1. What Are Diamonds?</h2>
        <p>Diamonds are the ecosystem currency of AI EARN. Users earn Diamonds through eligible AI interactions and participation in activities across the AI EARN ecosystem.</p>
        <p>Your membership plan determines how many Diamonds you can earn from eligible AI interactions. Higher membership plans provide increased Diamond earning opportunities, while users can also earn through other eligible ecosystem activities such as games, quests, referrals, and Earn More tasks.</p>
        <p>Diamonds can be accumulated and redeemed for USDC through the platform&apos;s available withdrawal system, subject to applicable withdrawal requirements and limits.</p>
      </section>

      <section><h2>2. AI chat rewards</h2>
        <p>Eligible completed AI chats can earn Diamonds. The Free plan and active membership entitlements have daily chat allowances and reward budgets. Reward amounts, daily limits and rolling 30-day caps depend on the plan and the reward policy in effect. The app displays the current allowance and remaining reward capacity. Chat allowance resets at 00:00 UTC.</p>
        <p>A chat must finish successfully and have an eligible reward allocation. A response may earn zero Diamonds when a limit or cap is reached, a request is not eligible, or the reward service cannot confirm the allocation. Sending more messages does not guarantee more rewards.</p>
      </section>

      <section><h2>3. Membership entitlements and complimentary Free access</h2>
        <p>Membership benefits begin only after the entitlement is recorded as active. Eligible entitlements may come from a verified purchase, a Diamond Spin reward, or an authorized gift. Their source does not change the plan’s chat allowance or reward calculation. Active plan benefits can combine where the app shows stacked entitlements; account and per-plan limits still apply. A membership grants access and reward eligibility, not a guaranteed Diamond amount.</p>
      </section>

      <section><h2>Complimentary Free Access After Membership Expiration</h2>
        <p>After all eligible membership entitlements in a membership cycle have expired, one complimentary Free access period becomes available. It starts at the latest expiry in that cycle. If different paid membership tiers were active in the same cycle, the highest tier determines the duration; the periods are not added together. The current policy applies the same tier and duration rule to qualifying purchased memberships, Diamond Spin Starter grants, and authorized gifts.</p>
        <table aria-label="Complimentary Free access duration by membership tier"><thead><tr><th scope="col">Paid membership</th><th scope="col">Complimentary Free access</th></tr></thead><tbody>
          <tr><td>Starter</td><td>30 days</td></tr>
          <tr><td>Basic</td><td>60 days</td></tr>
          <tr><td>Pro</td><td>90 days</td></tr>
          <tr><td>Business</td><td>120 days</td></tr>
          <tr><td>Elite</td><td>150 days</td></tr>
        </tbody></table>
        <p>For this benefit, one month means exactly 30 days. Complimentary Free access is an additional membership benefit. It is not a Diamond reward or cash payment, and it does not extend the paid membership itself.</p>
        <p>A new paid membership purchased during an active complimentary period supersedes its remaining days. Unused complimentary days do not accumulate or transfer to a new membership. Existing membership stacking rules remain unchanged, subject to the account and plan limits.</p>
      </section>

      <section><h2>4. Referrals</h2>
        <p>Referral commissions are 10% of eligible Diamonds earned from direct referrals’ qualifying AI chats. They do not apply to every activity or to indirect referrals. Fractional amounts carry forward; completed UTC-day settlements credit whole Diamonds to the referral ledger. You must claim settled, claimable rewards, and account verification and current plan-based referral limits may apply.</p>
        <p>Referral attribution must be genuine. Self-referrals, duplicate accounts, misleading attribution or attempts to evade a displayed referral cap can be rejected or investigated.</p>
      </section>

      <section><h2>5. Tasks, quests and community campaigns</h2>
        <p>AI EARN may offer platform tasks, quests, social tasks and community-funded campaigns. Each activity sets its own requirements, proof, reward, time window, participant limit and funding. Some submissions need manual review. A reward becomes claimable only after qualification or approval and while the activity’s available budget supports it. Campaigns can close when their time, participant or funding limit is reached.</p>
        <p>Subscription or referral milestones only pay the amount stated in the active quest. A subscription purchase by itself does not promise an extra campaign reward. Follow any disclosure and proof instructions shown by the campaign.</p>
      </section>

      <section><h2>6. Games and liquidity activities</h2>
        <p>Prediction rounds, Diamond Flip and Diamond Spin are optional and may be unavailable or subject to separate in-app rules. Paid prediction entries and paid game wagers can put Diamonds at risk; outcomes can return less than the amount committed or nothing. Free spins and respins do not use a new paid wager, but their rewards and fees still follow the displayed rules. Any winner allocation, fee, refund or claim follows the displayed rules for that round or game.</p>
        <p>Diamond Flip and other enabled stake pools let participants provide liquidity. Pool results can increase or reduce a position; returns are variable and not guaranteed. Unstaking can have a 24-hour cooldown, and an open game or settlement can delay changes. Read the current game terms, fees, risk and settlement rules before committing Diamonds.</p>
        <p>Diamond Spin can award feature benefits such as extra eligible chat uses or a Starter membership. These are account entitlements, not an automatic cash or Diamond payout. A promotion or spin has value only as described in its current rules.</p>
      </section>

      <section><h2>7. Withdrawals and Free chat reward eligibility</h2>
        <p>Diamond-to-USDC withdrawals may be disabled. When available, review the in-app quote and eligibility before submitting: the conversion rate, minimum, daily limit, fee, destination requirements and processing notice are configurable. A withdrawal request reserves the requested Diamonds while it is reviewed. It is complete only after the payout is verified on Solana. A processing notice is an estimate, not a guaranteed completion deadline. Rejected or failed requests are handled through the displayed refund process.</p>
        <p>While this policy is active, a withdrawal qualifies only when it is submitted while your account is on the Free plan on or after the recorded activation time and successfully completed on or after that time while the policy remains active. The submission-time membership status remains the classification if your membership changes while the request is pending. While a qualifying withdrawal restriction applies and you have no active non-Free membership subscription, chat access remains available but Free chats do not earn Diamonds. Purchased, Diamond Spin and gifted non-Free memberships all restore chat reward eligibility while active; the restriction resumes if they expire. Complimentary Free access alone does not lift it under the current rule. Deactivating the policy stops pending and future withdrawals from qualifying but does not erase a restriction already triggered. Previously earned Diamonds are not removed.</p>
      </section>

      <section><h2>8. Errors, review and corrections</h2>
        <p>Reward records are reconciled against the relevant chat, referral, campaign, game or payment activity. Some rewards remain pending until a scheduled settlement, staff review, or user claim. If a reward or balance appears incorrect, contact <a href="mailto:aiearnchat@gmail.com?subject=Reward%20policy%20support">aiearnchat@gmail.com</a> with your account email, the activity and its date, and any reference shown in the app. Never include your password, verification code or wallet recovery phrase.</p>
        <p>AI EARN may investigate a disputed or duplicate entry. Confirmed mistakes and improper awards may be corrected through an auditable ledger adjustment. Reserved Diamonds for a pending withdrawal or game are not available to spend elsewhere.</p>
      </section>

      <section><h2>9. Fair use and enforcement</h2>
        <p>Do not use bots, scripts, multiple accounts, fabricated proof, self-referrals, collusion or exploits to create or claim rewards. Do not manipulate games, campaign participation, account eligibility or withdrawal limits. AI EARN may review suspicious activity, decline or reverse an invalid or duplicate award, limit reward features, or restrict an account where the rules or applicable law allow.</p>
      </section>

      <section><h2>10. Other earning opportunities</h2>
        <p>Leaderboards, careers listings, subscription access and promotional announcements do not themselves promise Diamonds. A separate activity awards Diamonds only when its displayed rules say it does and its requirements are met. Any pay offered by an external employer through a Careers listing is separate from AI EARN rewards.</p>
        <p>For the general account and service terms, read the <Link href="/terms-of-service">Terms of Service</Link>. For questions about this policy or a reward, email <a href="mailto:aiearnchat@gmail.com">aiearnchat@gmail.com</a>.</p>
      </section>
    </main>
  </div>;
}
