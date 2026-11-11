type DiamondLoaderProps = {
  message?: string;
  accessibleLabel?: string;
  mode?: 'fullscreen' | 'content';
  size?: 'small' | 'medium' | 'large';
};

export function DiamondLoader({
  message = 'Loading activities',
  accessibleLabel,
  mode = 'fullscreen',
  size = 'medium',
}: DiamondLoaderProps) {
  const label = accessibleLabel || message;

  return (
    <div
      className={`diamond-loader diamond-loader-${mode} diamond-loader-${size}`}
      role="status"
      aria-live="polite"
      aria-label={label}
    >
      <svg className="diamond-loader-gem" viewBox="0 0 100 100" aria-hidden="true" focusable="false">
        <path d="M25 8h50l21 26-46 58L4 34 25 8Z" fill="var(--yellow)" stroke="var(--yellow)" strokeLinejoin="round" strokeWidth="3"/>
        <path d="m25 8 11 26h28L75 8M4 34h92M36 34l14 58 14-58M25 8l11 26M75 8 64 34" fill="none" stroke="#785c00" strokeLinecap="round" strokeLinejoin="round" strokeOpacity=".78" strokeWidth="2.5"/>
      </svg>
      <span className="diamond-loader-brand" aria-hidden="true">AI EARN</span>
      <span className="diamond-loader-message" aria-hidden="true">
        {message}<span className="diamond-loader-dots"/>
      </span>
      <span className="diamond-loader-progress" aria-hidden="true"><span/></span>
    </div>
  );
}
