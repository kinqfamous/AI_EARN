'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { topics as bundledTopics, topicFromHash, type TopicId } from '@/lib/roadmap/topics';
import styles from '@/app/roadmap/roadmap.module.css';

function Copy({ text }: { text: string }) {
  return <>{text.split(/(\*\*.*?\*\*)/g).map((part, i) => part.startsWith('**') ? <strong key={i}>{part.slice(2, -2)}</strong> : part)}</>;
}

export function RoadmapTopics({ topics = bundledTopics }: { topics?: typeof bundledTopics }) {
  const [selected, setSelected] = useState<TopicId>('overview');
  const links = useRef<Array<HTMLAnchorElement | null>>([]);
  useEffect(() => {
    const sync = () => {
      const topic = topicFromHash(window.location.hash);
      if (topic) setSelected(topic);
      else if (!window.location.hash) setSelected('overview');
    };
    sync();
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('popstate', sync);
    };
  }, []);

  function select(id: TopicId) {
    if (window.location.hash !== `#${id}`) window.history.pushState(null, '', `#${id}`);
    setSelected(id);
  }
  function navigate(event: KeyboardEvent<HTMLAnchorElement>, index: number) {
    let next: number;
    switch (event.key) {
      case 'ArrowRight': case 'ArrowDown': next = (index + 1) % topics.length; break;
      case 'ArrowLeft': case 'ArrowUp': next = (index + topics.length - 1) % topics.length; break;
      case 'Home': next = 0; break;
      case 'End': next = topics.length - 1; break;
      case ' ': event.preventDefault(); select(topics[index].id); return;
      default: return;
    }
    event.preventDefault();
    select(topics[next].id);
    links.current[next]?.focus();
  }

  return <div id="roadmap-article" className={styles.topicReader}>
    <div className={styles.topicNav} role="tablist" aria-label="Roadmap topics">
      {topics.map((topic, index) => <a key={topic.id} id={`tab-${topic.id}`} ref={node => { links.current[index] = node; }}
        href={`#${topic.id}`} role="tab" aria-selected={selected === topic.id} aria-controls={topic.id}
        tabIndex={selected === topic.id ? 0 : -1}
        onKeyDown={event => navigate(event, index)}
        onClick={event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault(); select(topic.id);
        }}>{topic.label}</a>)}
    </div>
    <article className={styles.article} aria-label="Phase 1 roadmap article">
      {topics.map(topic => <section key={topic.id} id={topic.id} className={styles.topicPanel} role="tabpanel"
        aria-labelledby={`tab-${topic.id}`} hidden={selected !== topic.id} tabIndex={0}>
        {topic.blocks.map((block, index) => block.kind === 'section' || (topic.id === 'overview' && index === 0)
          ? <h2 key={index}>{block.text}</h2>
          : block.kind === 'heading' ? <h3 key={index}>{block.text}</h3>
          : block.kind === 'list' ? <ul key={index}>{block.text.map(item => <li key={item}><Copy text={item.replace(/^- /, '')}/></li>)}</ul>
          : <p key={index}><Copy text={block.text}/></p>)}
      </section>)}
    </article>
  </div>;
}
