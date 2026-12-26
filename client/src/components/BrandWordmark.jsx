export default function BrandWordmark({ suffix = null }) {
  return (
    <div className="wordmark" aria-label={suffix ? `BirrDrop ${suffix}` : "BirrDrop"}>
      <img
        className="wordmark-mark"
        src="/images/brand/birrdrop-mark-dark.webp"
        alt=""
        width={28}
        height={28}
        aria-hidden="true"
        loading="eager"
        fetchPriority="high"
        decoding="async"
      />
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
