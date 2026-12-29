import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import { HERO_SLIDES } from "../utils/brand.js";

const GAP = 10;
const ROTATE_MS = 6000;

export default function Hero({ onPick }) {
  const trackRef = useRef(null);
  const indexRef = useRef(0);
  const pausedRef = useRef(false);
  const [index, setIndex] = useState(0);

  const goTo = useCallback((i) => {
    const el = trackRef.current;
    if (!el || !el.children[i]) return;
    el.scrollTo({ left: el.children[i].offsetLeft, behavior: "smooth" });
  }, []);

  const handleScroll = () => {
    const el = trackRef.current;
    if (!el || !el.children[0]) return;
    const step = el.children[0].offsetWidth + GAP;
    const i = Math.max(0, Math.min(HERO_SLIDES.length - 1, Math.round(el.scrollLeft / step)));
    indexRef.current = i;
    setIndex(i);
  };

  // Gentle auto-rotate; stops for good once the visitor touches the banner.
  useEffect(() => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce) return undefined;
    const timer = window.setInterval(() => {
      if (pausedRef.current || document.visibilityState !== "visible") return;
      goTo((indexRef.current + 1) % HERO_SLIDES.length);
    }, ROTATE_MS);
    return () => window.clearInterval(timer);
  }, [goTo]);

  return (
    <section className="hero" aria-roledescription="carousel" aria-label="Featured">
      <div
        className="hero-track"
        ref={trackRef}
        onScroll={handleScroll}
        onPointerDown={() => {
          pausedRef.current = true;
        }}
      >
        {HERO_SLIDES.map((slide, idx) => (
          <article
            key={slide.id}
            className="hero-slide"
            style={{ background: slide.bg, "--slide-accent": slide.accent || "#ffb300" }}
            aria-roledescription="slide"
          >
            <img
              src={slide.image}
              alt=""
              width={960}
              height={360}
              loading={idx === 0 ? "eager" : "lazy"}
              fetchPriority={idx === 0 ? "high" : undefined}
              decoding="async"
              onError={(e) => (e.currentTarget.style.display = "none")}
            />
            <div className="hero-copy hero-copy--mobile">
              <span className="hero-kicker">{slide.kicker}</span>
              <h2>{slide.title}</h2>
              <button type="button" className="hero-cta" onClick={() => onPick(slide.category)}>
                <span>{slide.cta}</span>
                <ArrowRight size={14} strokeWidth={2.5} aria-hidden="true" />
              </button>
            </div>
            <div className="hero-copy hero-copy--desktop">
              <span className="hero-kicker hero-kicker--desktop">
                {slide.desktopKicker || slide.kicker}
              </span>
              <h2>{slide.desktopTitle || slide.title}</h2>
              {slide.desktopSub && <p className="hero-sub--desktop">{slide.desktopSub}</p>}
              <div className="hero-cta-row--desktop">
                <button
                  type="button"
                  className="hero-cta"
                  onClick={() => onPick(slide.desktopCategory || slide.category)}
                >
                  <span>{slide.desktopCta || slide.cta}</span>
                  <ArrowRight size={14} strokeWidth={2.5} aria-hidden="true" />
                </button>
                {slide.desktopTrust && (
                  <span className="hero-trust--desktop">{slide.desktopTrust}</span>
                )}
              </div>
            </div>
          </article>
        ))}
      </div>

      <div className="hero-dots" role="tablist" aria-label="Choose banner">
        {HERO_SLIDES.map((slide, i) => (
          <button
            key={slide.id}
            type="button"
            role="tab"
            aria-selected={index === i}
            aria-label={slide.kicker}
            className={index === i ? "on" : ""}
            onClick={() => {
              pausedRef.current = true;
              goTo(i);
            }}
          />
        ))}
      </div>
    </section>
  );
}
