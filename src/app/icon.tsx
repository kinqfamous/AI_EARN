import { renderBrandIcon } from '@/lib/branding/metadata-images';

export const runtime = 'nodejs';
export const size = { width: 64, height: 64 };
export const contentType = 'image/png';

export default function Icon() {
  return renderBrandIcon(size.width);
}
