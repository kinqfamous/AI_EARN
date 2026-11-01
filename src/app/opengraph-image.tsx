import { renderOpenGraphImage } from '@/lib/branding/metadata-images';

export const runtime = 'nodejs';
export const alt = 'AI EARN — Chat. Earn Diamonds. Redeem Rewards.';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function OpenGraphImage() {
  return renderOpenGraphImage();
}
