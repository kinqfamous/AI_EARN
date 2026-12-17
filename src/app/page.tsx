import { libraryEnabled, readCatalog } from '@/lib/prompts/server';
import { currentHomepagePicks } from '@/lib/prompts/homepage';
import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { NewsletterForm } from '@/components/blog/NewsletterForm';
import { HomeAuthLink } from '@/components/HomeAuthLink';
import { HomeTransparency } from '@/components/home/HomeTransparency';
import { Studyweb3Logo } from '@/components/Studyweb3Logo';
import { readEcosystemStats, readLatestPublicPayoutSignature } from '@/lib/roadmap/ecosystem-stats-server';
import { ArrowDownLeft, ArrowRight, ArrowUpRight, Check, CircleHelp, Droplets, Gamepad2, Gem, MessageSquareText, ShieldCheck, Sparkles, Users, Wallet } from 'lucide-react';
import styles from './home.module.css';

const siteUrl = 'https://aiearn.chat/';
const siteOrigin = 'https://aiearn.chat';
const title = 'AI EARN – Chat with AI, Earn Rewards & Redeem USDC';
const description = 'Chat with AI and earn rewards with AI EARN. Explore daily AI prompts, career tools, and digital rewards redeemable for USDC on Solana.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: siteUrl },
  openGraph: {
    type: 'website', url: siteUrl, siteName: 'AI EARN', title, description,
    images: [{ url: '/opengraph-image', width: 1200, height: 630, alt: 'AI EARN — Chat with AI. Earn Rewards.' }],
  },
  twitter: { card: 'summary_large_image', title, description, images: ['/opengraph-image'] },
};

const platformDescription = 'AI EARN is an AI-powered rewards ecosystem. Chat-to-Earn is its first product, and Diamonds are the in-app reward unit.';

const faqs = [
  { question: 'What is AI EARN?', answer: platformDescription },
  { question: 'What are Diamonds and how do I earn them?', answer: 'Diamonds are the in-app reward units AI EARN records for eligible activity. In Chat-to-Earn, eligible AI conversations can earn rewards under your account plan and the current reward rules. Eligibility and limits apply.' },
  { question: 'Is AI EARN free to use?', answer: 'A Free membership is available. Optional paid memberships can provide additional plan features; current prices, allowances, and terms are shown in the app before purchase.' },
  { question: 'How can I redeem eligible rewards for USDC?', answer: 'Eligible, settled Diamonds may be submitted for withdrawal as native USDC on Solana when the withdrawal service is available. Minimums, limits, fees, account eligibility, review, and processing terms apply. Blockchain transfers cannot be reversed.' },
  { question: 'Are games or liquidity provision guaranteed to earn rewards?', answer: 'No. Predict Number and Diamond Flip involve variable outcomes and can result in losing staked or wagered diamonds. Liquidity positions are exposed to pool performance and can lose value. Review each activity’s current terms, limits, and risks before participating.' },
  { question: 'Are tasks and games always available?', answer: 'No. Activities are shown when available and may have their own eligibility rules, funding, terms, and participation limits.' },
];

const organizationId = `${siteOrigin}/#organization`;
const structuredData = {
  '@context': 'https://schema.org',
  '@graph': [
    { '@type': 'Organization', '@id': organizationId, name: 'Studyweb3', url: siteOrigin, description: 'Studyweb3 focuses on developing innovative digital products and exploring opportunities across artificial intelligence and Web3.', sameAs: ['https://x.com/studyweb3_0?s=11'] },
    { '@type': 'WebSite', '@id': `${siteUrl}#website`, name: 'AI EARN', url: siteUrl, publisher: { '@id': organizationId }, inLanguage: 'en' },
    { '@type': 'SoftwareApplication', '@id': `${siteUrl}#application`, name: 'AI EARN', creator: { '@id': organizationId }, publisher: { '@id': organizationId }, applicationCategory: 'WebApplication', operatingSystem: 'Web', url: siteUrl, description },
    { '@type': 'FAQPage', mainEntity: faqs.map(({ question, answer }) => ({ '@type': 'Question', name: question, acceptedAnswer: { '@type': 'Answer', text: answer } })) },
  ],
};

export default async function HomePage() {
  const [ecosystemStats, latestPayoutSignature] = await Promise.all([readEcosystemStats(), readLatestPublicPayoutSignature()]);
  const promptPreview = libraryEnabled() ? await readCatalog().then(catalog => currentHomepagePicks(catalog.picks)).catch(() => []) : [];
  return <div className={styles.page}>
    <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData).replace(/</g, '\\u003c') }}/>
    <header className={styles.header}>
      <Link href="/" className={styles.brand} aria-label="AI EARN home"><Image src="/branding/ai-earn-logo.png" width={38} height={38} alt="" priority/><span>AI EARN</span></Link>
      <nav className={styles.nav} aria-label="Main navigation"><a href="#how-it-works">How it works</a><a href="#utilities">Explore</a><Link href="/roadmap">Roadmap</Link><Link href="/careers">Careers</Link><Link href="/blog" prefetch={false}>Blog</Link></nav>
      <div className={styles.headerActions}><Link href="/blog" className={styles.mobileBlog} prefetch={false}>Blog</Link><HomeAuthLink href="/login" className={styles.login} authenticatedLabel="Open dashboard">Log in</HomeAuthLink><HomeAuthLink href="/register" className={styles.smallCta} authenticatedLabel={<>Open dashboard <ArrowRight size={15}/></>}>Create account <ArrowRight size={15}/></HomeAuthLink></div>
    </header>

    <main>
      <section className={styles.hero}>
        <div className={styles.heroGrid}>
          <div className={styles.heroCopy}>
            <span className={styles.kicker}><Sparkles size={14}/> AI CHAT · DIGITAL REWARDS</span>
            <h1>Chat with AI. <span>Earn Rewards.</span></h1>
            <p>Access AI-powered tools, explore new opportunities, and earn rewards through eligible AI conversations. Use your rewards within AI EARN or redeem eligible, settled rewards for USDC on Solana when withdrawals are available.</p>
            <div className={styles.heroActions}><HomeAuthLink href="/register" className={styles.primaryCta} authenticatedLabel={<>Continue to AI EARN <ArrowRight size={17}/></>}>Get started free <ArrowRight size={17}/></HomeAuthLink><Link href="/roadmap" className={styles.textCta}>Explore the roadmap <ArrowUpRight size={16}/></Link></div>
            <p className={styles.microcopy}><ShieldCheck size={14}/> Rewards depend on eligibility, account limits, and current platform rules. No earnings are guaranteed.</p>
          </div>
          <div className={styles.heroVisual} aria-label="Illustration of an AI conversation and an eligible chat reward" role="img">
            <div className={styles.visualGlow}/><div className={styles.visualTop}><span className={styles.windowDots}><i/><i/><i/></span><span>AI EARN ASSISTANT</span><span className={styles.liveDot}>● READY</span></div>
            <div className={styles.chatBubble}><span className={styles.bubbleIcon}><MessageSquareText size={16}/></span><div><small>YOU</small><p>Help me understand how solar panels work.</p></div></div>
            <div className={`${styles.chatBubble} ${styles.reply}`}><span className={styles.aiIcon}><Sparkles size={16}/></span><div><small>AI EARN</small><p>Let’s break it down, from sunlight to usable electricity…</p></div></div>
            <div className={styles.rewardCard}><span className={styles.gemIcon}><Gem size={20}/></span><span><small>ELIGIBLE CHAT REWARD</small><b>Diamonds added to your account</b></span><Check className={styles.rewardCheck} size={17}/></div>
            <div className={styles.visualCaption}>Chat first. Discover more as you go.</div>
          </div>
        </div>
        <div className={styles.heroFoot}><span><Gem size={15}/> Eligible chat rewards</span><span><Gamepad2 size={15}/> Games &amp; activities</span><span><Wallet size={15}/> Solana ecosystem</span></div>
      </section>

      <section id="how-it-works" className={styles.section}>
        <div className={styles.sectionHeading}><span className={styles.eyebrow}>A SIMPLE PLACE TO START</span><h2>One conversation at a time.</h2><p>{platformDescription}</p></div>
        <div className={styles.steps}><article><span className={styles.stepNumber}>01</span><div className={styles.stepIcon}><MessageSquareText/></div><h3>Start a conversation</h3><p>Ask the AI assistant questions, explore ideas, or work through everyday topics.</p></article><article><span className={styles.stepNumber}>02</span><div className={styles.stepIcon}><Gem/></div><h3>Earn when eligible</h3><p>Some completed conversations can earn rewards called Diamonds based on your plan and the current reward policy.</p></article><article><span className={styles.stepNumber}>03</span><div className={styles.stepIcon}><ArrowUpRight/></div><h3>Explore the ecosystem</h3><p>Use your account to see available games, tasks, membership options, and wallet features.</p></article></div>
      </section>

      <section id="utilities" className={`${styles.section} ${styles.utilitySection}`}>
        <div className={styles.sectionHeading}><span className={styles.eyebrow}>MORE WAYS TO TAKE PART</span><h2>Explore the rewards ecosystem.</h2><p>Availability, participation rules, and outcomes vary by feature. Check each activity for its current details.</p></div>
        <div className={styles.utilityGrid}>
          <article className={styles.utilityCard}><div className={styles.utilityIcon}><Gamepad2/></div><span className={styles.cardLabel}>PLAY</span><h3>Games</h3><p>Try Predict Number or Diamond Flip when available. Both involve risk: you can lose Diamonds you stake or wager.</p><HomeAuthLink href="/register" className="" authenticatedLabel="Open dashboard">See activities <ArrowRight size={15}/></HomeAuthLink></article>
          <article className={styles.utilityCard}><div className={styles.utilityIcon}><Users/></div><span className={styles.cardLabel}>CONTRIBUTE</span><h3>Community tasks</h3><p>Browse eligible community tasks and quests. Rewards depend on task funding, review, and the posted participation terms.</p><HomeAuthLink href="/register" className="" authenticatedLabel="Open dashboard">Explore the platform <ArrowRight size={15}/></HomeAuthLink></article>
          <article className={styles.utilityCard}><div className={styles.utilityIcon}><Droplets/></div><span className={styles.cardLabel}>STAKE</span><h3>One shared Stake pool</h3><p>Eligible users can support Diamond Flip and Diamond Spin through one pool. Stake value can decline, and withdrawals have a 24-hour cooldown.</p><Link href="/roadmap">Understand the ecosystem <ArrowRight size={15}/></Link></article>
        </div>
        <p className={styles.riskNote}><ShieldCheck size={16}/> Games and liquidity provision carry risk. They are not savings products, and no outcome or return is promised. Review the in-app rules and risk information before participating.</p>
      </section>

      <section className={`${styles.section} ${styles.membership}`}>
        <div><span className={styles.eyebrow}>CHOOSE WHAT FITS</span><h2>Start free.<br/><span>Upgrade only if you want.</span></h2><p>AI EARN offers a Free membership and optional paid plans. Plan prices, chat allowances, reward policies, and current benefits are shown in the app and may change.</p><HomeAuthLink href="/register" className={styles.primaryCta} authenticatedLabel={<>Open dashboard <ArrowRight size={17}/></>}>Compare membership options <ArrowRight size={17}/></HomeAuthLink></div>
        <div className={styles.membershipAside}><div className={styles.planRow}><span className={styles.planCheck}><Check size={15}/></span><span><b>Free membership</b><small>A way to get started with AI EARN</small></span><span className={styles.included}>AVAILABLE</span></div><div className={styles.planRow}><span className={styles.planCheck}><Check size={15}/></span><span><b>Optional paid plans</b><small>Current details shown before purchase</small></span><ArrowRight size={16}/></div><div className={styles.membershipFineprint}>The public roadmap and payout summary are available without a subscription.</div></div>
      </section>

      <section className={styles.withdrawal}>
        <div className={styles.withdrawalIcon}><ArrowDownLeft/></div><div><span className={styles.eyebrow}>SOLANA · NATIVE USDC</span><h2>Redeem eligible rewards for USDC.</h2><p>When withdrawals are available, eligible, settled Diamonds can be submitted for native USDC on Solana. Minimums, limits, fees, account checks, review, and processing terms apply. Completed blockchain transfers cannot be reversed.</p><HomeAuthLink href="/register" className={styles.darkCta} authenticatedLabel={<>Open dashboard <ArrowRight size={16}/></>}>Learn about AI EARN <ArrowRight size={16}/></HomeAuthLink></div><div className={styles.withdrawalNote}>Withdrawal availability and terms are confirmed in the app. A request is not a guaranteed or instant payout.</div>
      </section>

      {libraryEnabled() && <section className={styles.section}>
        <div className={styles.sectionHeading}><span className={styles.eyebrow}>DAILY PUBLIC PICKS</span><h2>Discover AI-Powered Prompts</h2>
          <p>Explore public prompts for business, education, career, and creativity. These homepage picks rotate daily. Free prompt access is available, with selection limits and paid membership access shown in the library.</p></div>
        {promptPreview.length > 0 && <ul className={styles.promptPreview}>{promptPreview.map(prompt => <li key={prompt.id}><Link href={`/prompts/${prompt.slug}`}><b>{prompt.title}</b><span>{prompt.description}</span></Link></li>)}</ul>}
        <div className={styles.heroActions}><Link className={styles.primaryCta} href="/prompts">Explore Prompt Library <ArrowRight size={16}/></Link>
          <Link href="/prompts/business">Business</Link><Link href="/prompts/education">Education</Link>
          <Link href="/prompts/career">Career</Link><Link href="/prompts/creativity">Creativity</Link></div>
      </section>}

      <HomeTransparency stats={ecosystemStats} latestPayoutSignature={latestPayoutSignature}/>

      <section className={`${styles.section} ${styles.publicLinks}`}>
        <div><span className={styles.eyebrow}>OPEN INFORMATION</span><h2>See how the ecosystem is built.</h2></div>
        <Link href="/roadmap" className={styles.publicLink}><span className={styles.publicLinkIcon}><CircleHelp/></span><span><b>AI EARN Roadmap</b><small>Read about the project’s published direction</small></span><ArrowUpRight size={18}/></Link>
      </section>

      <section className={`${styles.section} ${styles.faq}`}>
        <div className={styles.sectionHeading}><span className={styles.eyebrow}>GOOD TO KNOW</span><h2>Frequently asked questions.</h2></div>
        <div className={styles.faqList}>{faqs.map(({ question, answer }) => <details key={question}><summary>{question}<span>+</span></summary><p>{answer}</p></details>)}</div>
      </section>

      <section className={styles.finalCta}><span className={styles.eyebrow}>YOUR NEXT QUESTION STARTS HERE</span><h2>Curious? Start a chat.</h2><p>Create an account to meet the AI EARN assistant and explore what’s available.</p><div className={styles.heroActions}><HomeAuthLink href="/register" className={styles.primaryCta} authenticatedLabel={<>Continue to AI EARN <ArrowRight size={17}/></>}>Create your free account <ArrowRight size={17}/></HomeAuthLink><HomeAuthLink href="/login" className={styles.lightTextCta} authenticatedLabel="Open dashboard">Already a member? Log in</HomeAuthLink></div></section>
      <div className="blog-newsletter-home"><NewsletterForm source="home"/></div>
    </main>

    <footer className={styles.footer}><Link href="/" className={styles.brand}><Image src="/branding/ai-earn-logo.png" width={32} height={32} alt=""/><span>AI EARN</span></Link><p>AI chat and digital rewards for eligible participation.</p><nav aria-label="Footer navigation"><details className={styles.aboutDisclosure}><summary>About</summary><div className={styles.aboutContent}><h2>About AI EARN</h2><p>AI EARN is an AI-powered digital rewards platform that brings together AI-powered conversations, interactive experiences, and digital rewards with blockchain-based reward redemption.</p><h3>The organization behind AI EARN</h3><Studyweb3Logo/><p>Studyweb3 is the organization behind AI EARN. It focuses on building innovative digital products and exploring opportunities across artificial intelligence and Web3.</p><h3>Our long-term vision</h3><p>Studyweb3&apos;s long-term vision is to explore how artificial intelligence and emerging technologies can power interconnected digital ecosystems, creating new forms of digital participation and useful digital experiences. AI EARN represents one initiative within this broader vision.</p><a href="https://x.com/studyweb3_0?s=11" target="_blank" rel="noopener noreferrer">Studyweb3 on X</a></div></details><Link href="/roadmap">Roadmap</Link><Link href="/careers">Careers</Link><Link href="/blog" prefetch={false}>Blog</Link><Link href="/privacy-policy">Privacy Policy</Link><Link href="/reward-policy">Reward Policy</Link><Link href="/terms-of-service">Terms of Service</Link><HomeAuthLink href="/login" className="" authenticatedLabel="Open dashboard">Log in</HomeAuthLink><HomeAuthLink href="/register" className="" authenticatedLabel="Open dashboard">Create account</HomeAuthLink><a href="mailto:Aiearnchat@gmail.com">Support</a></nav></footer>
  </div>;
}
