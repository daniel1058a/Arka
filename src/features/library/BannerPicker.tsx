import { useEffect, useId, useRef, useState } from "react";
import { coverFileTypes, type useCoverDraft } from "../../components/CoverPicker";
import { useLocale } from "../../locales/locale";
import type { Banner } from "../../services/catalog";
import { useImageSource } from "../../services/images";
import { BannerControls, BannerFrame, BannerImage } from "./BannerFrame";
import { BannerPreview } from "./BannerPreview";

export function BannerPicker({ banner, draft, title, average, genres, slideCount, x, y, onPosition }: {
  banner: Banner | null;
  draft: ReturnType<typeof useCoverDraft>;
  title: string;
  average: number | null;
  genres: string;
  slideCount: number;
  x: number;
  y: number;
  onPosition: (axis: "x" | "y", value: number) => void;
}) {
  const { t, count } = useLocale();
  const copy = t.homeBanner;
  const { file, removed } = draft;
  const savedImage = useImageSource(!removed && !file ? banner?.key : null, "home");
  const [preview, setPreview] = useState<{ file: File; url: string } | null>(null);
  const [measured, setMeasured] = useState<{ src: string; width: number; height: number } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const chooserId = useId();
  const chooser = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPreview({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const src = file ? (preview?.file === file ? preview.url : null) : savedImage;
  const size = file ? (measured?.src === src ? measured : null) : src ? banner : null;

  return (
    <fieldset className="cover-picker banner-picker">
      <legend>{copy.field}</legend>
      <div className="field">
        <label htmlFor={chooserId}>{copy.choose}</label>
        <input id={chooserId} ref={chooser} type="file" accept={coverFileTypes} onChange={(event) => {
          if (!draft.choose(event.currentTarget.files?.[0])) event.currentTarget.value = "";
        }} />
        <p className="field-hint">{copy.hint}</p>
      </div>
      {src && src !== failed && <>
        <BannerPreview>
          <BannerFrame title={title.trim() || t.library.title} average={average} genres={genres}
            controls={<BannerControls index={0} slides={Array.from({ length: slideCount }, (_, id) => ({ id, title: "" }))} />}
            art={<BannerImage src={src} x={x} y={y} onLoad={(event) => {
              const { naturalWidth, naturalHeight } = event.currentTarget;
              if (file && naturalWidth && naturalHeight) setMeasured({ src, width: naturalWidth, height: naturalHeight });
            }} onError={() => setFailed(src)} />} />
        </BannerPreview>
        {size && <p className="field-hint">{copy.size(count(size.width), count(size.height))}</p>}
        {size && size.width < 1920 && <p className="banner-picker__warning">{copy.small}</p>}
        <div className="banner-picker__positions">
          <label className="field">
            <span>{copy.horizontal} <span aria-hidden="true">{x}%</span></span>
            <input type="range" min={0} max={100} value={x} onChange={(event) => onPosition("x", event.target.valueAsNumber)} />
          </label>
          <label className="field">
            <span>{copy.vertical} <span aria-hidden="true">{y}%</span></span>
            <input type="range" min={0} max={100} value={y} onChange={(event) => onPosition("y", event.target.valueAsNumber)} />
          </label>
        </div>
      </>}
      {src && src === failed && <p className="catalog-error" role="alert">{t.library.errors.invalid_cover}</p>}
      {(file || (banner && !removed)) && <button type="button" onClick={() => {
        draft.remove();
        if (chooser.current) chooser.current.value = "";
      }}>{copy.remove}</button>}
    </fieldset>
  );
}
