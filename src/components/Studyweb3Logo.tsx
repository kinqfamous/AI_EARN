import { existsSync, statSync } from 'node:fs';
import Image from 'next/image';

const logoPath = '/branding/studyweb3-logo.png';

export function Studyweb3Logo() {
  const filePath = `public${logoPath}`;
  if (!existsSync(filePath) || statSync(filePath).size === 0) return null;
  return <span style={{ position: 'relative', display: 'block', width: 180, height: 64 }}>
    <Image src={logoPath} alt="Studyweb3" fill sizes="180px" style={{ objectFit: 'contain', objectPosition: 'left center' }}/>
  </span>;
}
