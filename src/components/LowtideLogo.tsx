export function LowtideLogo({ className = "h-9 w-9" }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 36 36"
      fill="none"
      className={className}
      aria-label="Lowtide logo"
    >
      <rect width="36" height="36" rx="9" fill="#081220" />
      <rect
        x="0.75"
        y="0.75"
        width="34.5"
        height="34.5"
        rx="8.25"
        stroke="#22d3ee"
        strokeOpacity="0.38"
        strokeWidth="1.5"
      />
      <line
        x1="7"
        y1="9.5"
        x2="29"
        y2="9.5"
        stroke="#38bdf8"
        strokeOpacity="0.38"
        strokeWidth="1.4"
        strokeDasharray="2.5 2.5"
        strokeLinecap="round"
      />
      <path d="M11.5 26.5L18 13.5L24.5 26.5H11.5Z" fill="#0f2942" />
      <path d="M18 13.5L24.5 26.5H18V13.5Z" fill="#1e3a5f" />
      <path d="M18 13.5L14.8 19.9L18 18.4L21.2 19.9L18 13.5Z" fill="#e2e8f0" fillOpacity="0.92" />
      <path
        d="M5.5 23.8C9 21.6 12.2 21.6 15.6 23.8C19 26 22.2 26 25.6 23.8C27.4 22.7 29 22.4 30.5 22.8"
        stroke="#22d3ee"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <path
        d="M7.5 28.2C10.8 26.5 13.8 26.5 17 28.2C20.2 29.8 23.4 29.8 26.8 28.2"
        stroke="#0891b2"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}