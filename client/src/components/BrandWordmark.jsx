import { useId } from "react";

export default function BrandWordmark({ suffix = null }) {
  const uid = useId().replace(/:/g, "");
  const clipId = `bd-clip-${uid}`;
  const maskId = `bd-mask-${uid}`;

  return (
    <div className="wordmark" aria-label={suffix ? `BirrDrop ${suffix}` : "BirrDrop"}>
      <svg
        className="wordmark-mark"
        viewBox="0 0 158 188"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <clipPath id={clipId}>
            <path d="M26 0H92C125.137 0 148 21.8 148 51C148 67.2 140.4 81.2 127.8 90.2C145.4 98.4 158 115.6 158 137C158 167.8 134.2 188 100 188H26C11.641 188 0 176.359 0 162V26C0 11.641 11.641 0 26 0Z" />
          </clipPath>
          <mask id={maskId}>
            <rect x="0" y="0" width="158" height="188" fill="#ffffff" />
            <path d="M46 44H86C91.523 44 96 48.477 96 54V132H116L81 188L46 132H66V86H46V44Z" fill="#000000" />
          </mask>
        </defs>
        <g clipPath={`url(#${clipId})`} mask={`url(#${maskId})`}>
          <rect x="0" y="0" width="158" height="188" fill="currentColor" />
          <path d="M0 0H158V94H94V44H0V0Z" fill="var(--accent, #ff4d2e)" />
          <polygon points="0,98 78,188 0,188" fill="var(--accent, #ff4d2e)" />
        </g>
      </svg>
      <span className="wordmark-text" aria-hidden="true">
        <span className="wordmark-lead">Birr</span>
        <span className="wordmark-tail">
          Dr
          <svg
            className="wordmark-drop"
            viewBox="0 0 20 22"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
            focusable="false"
          >
            <path
              fillRule="evenodd"
              clipRule="evenodd"
              fill="currentColor"
              d="M10 1.2C10 1.2 18.2 9.4 18.2 14.3C18.2 18.65 14.55 21.4 10 21.4C5.45 21.4 1.8 18.65 1.8 14.3C1.8 9.4 10 1.2 10 1.2ZM10 10.6C7.95 10.6 6.45 12.1 6.45 14.2C6.45 16.3 7.95 17.75 10 17.75C12.05 17.75 13.55 16.3 13.55 14.2C13.55 12.1 12.05 10.6 10 10.6Z"
            />
          </svg>
          p
        </span>
      </span>
      {suffix ? <small> {suffix}</small> : null}
    </div>
  );
}
