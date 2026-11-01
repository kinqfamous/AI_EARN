import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';

async function officialLogoDataUri() {
  const logo = await readFile(join(process.cwd(), 'public', 'branding', 'ai-earn-logo.png'));
  return `data:image/png;base64,${logo.toString('base64')}`;
}

export async function renderBrandIcon(size: number) {
  const logo = await officialLogoDataUri();
  return new ImageResponse(
    <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#ffffff', overflow: 'hidden' }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={logo} width={size} height={size} alt="" style={{ width: size, height: size, objectFit: 'contain' }}/>
    </div>,
    { width: size, height: size },
  );
}

export async function renderOpenGraphImage() {
  const logo = await officialLogoDataUri();
  return new ImageResponse(
    <div style={{ width: 1200, height: 630, display: 'flex', padding: 28, background: '#fff8df', fontFamily: 'Arial, sans-serif' }}>
      <div style={{ width: 490, height: 574, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#ffffff', borderRadius: 26, border: '2px solid #f0e5c4' }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={logo} width={450} height={450} alt="" style={{ width: 450, height: 450, objectFit: 'contain' }}/>
      </div>
      <div style={{ flex: 1, height: 574, display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: '42px 44px' }}>
        <div style={{ display: 'flex', alignItems: 'center', alignSelf: 'flex-start', padding: '10px 17px', borderRadius: 20, background: '#ffc400', color: '#181818', fontSize: 17, fontWeight: 700, letterSpacing: 1.2 }}>AI POWERED REWARDS</div>
        <div style={{ marginTop: 25, color: '#181818', fontSize: 78, lineHeight: 1, fontWeight: 800, letterSpacing: -3 }}>AI EARN</div>
        <div style={{ display: 'flex', flexDirection: 'column', marginTop: 25, color: '#181818', fontSize: 34, lineHeight: 1.25, fontWeight: 700 }}>
          <span>Chat. Earn Diamonds.</span>
          <span>Redeem Rewards.</span>
        </div>
        <div style={{ marginTop: 18, color: '#625a43', fontSize: 19, lineHeight: 1.45 }}>Chat with AI and earn through eligible conversations.</div>
        <div style={{ marginTop: 35, color: '#806500', fontSize: 19, fontWeight: 700 }}>aiearn.chat</div>
      </div>
      <div style={{ position: 'absolute', right: 0, top: 0, width: 12, height: 630, background: '#ffc400' }}/>
    </div>,
    { width: 1200, height: 630 },
  );
}
