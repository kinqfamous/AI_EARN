'use client';

import { useState } from 'react';
import { DiamondFlipManagementPanel } from '@/components/admin/DiamondFlipManagementPanel';
import { PredictionManagementPanel } from '@/components/admin/PredictionManagementPanel';
import { DiamondSpinManagementPanel, type DiamondSpinAdminView } from '@/components/admin/DiamondSpinManagementPanel';

const sections = [
  { id: 'overview', label: 'Overview' },
  { id: 'prediction', label: 'Prediction Game' },
  { id: 'flip', label: 'Diamond Flip' },
  { id: 'spin', label: 'Diamond Spin' },
  { id: 'staking', label: 'Staking' },
  { id: 'promotions', label: 'Free Spin Promotions' },
] as const;
type Section = typeof sections[number]['id'];

const legacySection: Record<string, Section> = {
  '/admin/prediction': 'prediction',
  '/admin/diamond-flip': 'flip',
  '/admin/diamond-spin': 'promotions',
};

export function initialGamesStakingSection(path: string): Section {
  return legacySection[path] ?? 'overview';
}

export function GamesStakingManagementPanel({ initialSection = 'overview' }: { initialSection?: Section }) {
  const [selected, setSelected] = useState<Section>(initialSection);
  const panelId = `games-staking-panel-${selected}`;
  const spinView: DiamondSpinAdminView | null = selected === 'spin' ? 'spin'
    : selected === 'staking' ? 'staking'
      : selected === 'promotions' ? 'promotions' : null;

  return <section aria-label="Games and staking management">
    <div className="games-staking-tabs" role="group" aria-label="Games and staking sections">
      {sections.map((section) => <button
        type="button"
        aria-pressed={selected === section.id}
        className={`games-staking-tab${selected === section.id ? ' active' : ''}`}
        key={section.id}
        onClick={() => setSelected(section.id)}
      >{section.label}</button>)}
    </div>
    <div id={panelId} role="region" aria-label={`${sections.find((section) => section.id === selected)?.label} management`} className="games-staking-panel">
      {selected === 'overview' && <div className="games-staking-overview">
        <article className="card"><h3>Prediction Game</h3><p>Manage rounds, entries, schedules, prize pools, and game settings. Predict Number remains independent from Stake liquidity.</p><button type="button" className="btn btn-primary" onClick={() => setSelected('prediction')}>Open Prediction Game</button></article>
        <article className="card"><h3>Diamond Flip</h3><p>Manage availability, launch settings, wager limits, fees, and Diamond Flip operations.</p><button type="button" className="btn btn-primary" onClick={() => setSelected('flip')}>Open Diamond Flip</button></article>
        <article className="card"><h3>Diamond Spin</h3><p>Manage Diamond Spin availability and launch settings.</p><button type="button" className="btn btn-primary" onClick={() => setSelected('spin')}>Open Diamond Spin</button></article>
        <article className="card"><h3>Staking</h3><p>Review shared pool liquidity, exposure, and game funding settings.</p><button type="button" className="btn btn-primary" onClick={() => setSelected('staking')}>Open Staking</button></article>
        <article className="card"><h3>Free Spin Promotions</h3><p>Grant free spins, manage limited promotions, and review claims and redemptions.</p><button type="button" className="btn btn-primary" onClick={() => setSelected('promotions')}>Open Promotions</button></article>
      </div>}
      {selected === 'prediction' && <PredictionManagementPanel/>}
      {selected === 'flip' && <DiamondFlipManagementPanel/>}
      {spinView && <DiamondSpinManagementPanel view={spinView}/>}
    </div>
  </section>;
}
