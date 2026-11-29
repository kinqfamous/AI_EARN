import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { Diamond, MessageCircle, Gamepad2, ArrowLeftRight, Users, Network, Mail, ExternalLink } from 'lucide-react';
import { readPublishedRoadmap } from '@/lib/roadmap/published-server';
import { groupRoadmapTopics } from '@/lib/roadmap/topics';
import { SupplyDashboard } from '@/components/roadmap/SupplyDashboard';
import { RoadmapTopics } from '@/components/roadmap/RoadmapTopics';
import { RoadmapTheme } from '@/components/roadmap/RoadmapTheme';
import styles from './roadmap.module.css';

const title = 'AI EARN Roadmap | Building an AI-Powered Rewards Ecosystem';
const description = 'Explore the AI EARN Phase 1 roadmap for Chat-to-Earn, Diamond utility and supply transparency, with planned reward features and future development.';
export const metadata: Metadata = {
  title, description, alternates: { canonical: 'https://aiearn.chat/roadmap' },
  openGraph: { title, description, url: 'https://aiearn.chat/roadmap' },
  twitter: { title, description },
};
const icons = { foundation: MessageCircle, utility: Gamepad2, economy: ArrowLeftRight, community: Users, chain: Network };
export const dynamic = 'force-dynamic';
export default async function RoadmapPage() {
  const { document } = await readPublishedRoadmap();
  const milestones = document?.milestones ?? [];
  const topics = groupRoadmapTopics(document?.article ?? [{ kind: 'paragraph', text: 'The current published roadmap could not be verified. Please try again shortly.' }]);
  return <div className={styles.page}>
    <RoadmapTheme/>
    <a className={styles.skip} href="#roadmap-article">Skip to roadmap</a>
    <header className={styles.topbar}><Link href="/" className="brand"><Image src="/branding/ai-earn-logo.png" width={38} height={38} alt=""/>AI EARN</Link><Link className="btn" href="/dashboard">Open app <ExternalLink size={15}/></Link></header>
    <main className={styles.container}>
      <header className={styles.intro}><span className={styles.eyebrow}><Diamond size={16}/> ECOSYSTEM DOCUMENT · PHASE 1</span><h1>AI EARN — Phase 1 Ecosystem Roadmap</h1><p className={styles.subtitle}>Building an AI-Powered Rewards Ecosystem</p><div className={styles.rule}/><p>Chat-to-Earn is AI EARN’s first product. Eligible AI conversations can earn rewards called Diamonds. This roadmap describes current features and planned work. Availability can vary by feature.</p></header>
      <RoadmapTopics topics={topics}/>
      <section className={styles.journey} aria-labelledby="journey-title"><span className={styles.eyebrow}>DEVELOPMENT DIRECTION</span><h2 id="journey-title">AI EARN — Phase 1 Journey</h2><p>An overview of our ecosystem development direction.</p><ol className={styles.timeline}>{milestones.map((stage, index) => { const Icon = icons[stage.icon]; return <li key={stage.title}><div className={styles.marker}><Icon size={21} aria-hidden="true"/></div><span className={styles.stage}>STAGE {String(index + 1).padStart(2, '0')}</span><h3>{stage.title}</h3><p>{stage.description}</p></li>; })}</ol><p className={styles.caption}>Stages illustrate our development direction and may not be completed in the order shown. Additional ecosystem utilities may be introduced.</p></section>
      <SupplyDashboard/>
      <section className={styles.contact} aria-labelledby="contact-title"><span className={styles.eyebrow}>OFFICIAL CHANNELS</span><h2 id="contact-title">Stay Connected With AI EARN</h2><p>For roadmap updates, ecosystem announcements, partnership inquiries and support, reach us through our official channels.</p><div className={styles.contactLinks}><a className="btn" href="mailto:Aiearnchat@gmail.com"><Mail size={18}/>Aiearnchat@gmail.com</a><a className="btn" href="https://x.com/AiearnChat" target="_blank" rel="noopener noreferrer"><ExternalLink size={18}/>X: @AiearnChat</a></div></section>
    </main><footer className={styles.footer}><Link href="https://aiearn.chat">aiearn.chat</Link><span>AI EARN · Phase 1 Ecosystem Roadmap</span></footer>
  </div>;
}
