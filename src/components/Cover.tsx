import { useState } from "react";
import { useLocale } from "../locales/locale";
import { useImageSource, type ImageVariant } from "../services/images";

export function Cover({ coverKey, fallbackKey, imageUrl, placeholder, panorama = false, eager = false, variant = panorama ? "panorama" : "thumbnail" }: {
  coverKey: string | null;
  fallbackKey?: string | null;
  imageUrl?: string;
  placeholder?: string;
  panorama?: boolean;
  eager?: boolean;
  variant?: ImageVariant;
}) {
  const { t } = useLocale();
  const [failed, setFailed] = useState<string[]>([]);
  const key = [coverKey, fallbackKey].find((value): value is string => !!value && !failed.includes(value));
  const draft = imageUrl && !failed.includes(imageUrl) ? imageUrl : undefined;
  const persisted = useImageSource(draft ? null : key, variant);
  const src = draft ?? persisted;
  return (
    <div className={panorama ? "cover cover--panorama" : "cover"}>
      {src ? (
        <img src={src} alt="" loading={eager ? "eager" : "lazy"} decoding="async"
          onError={() => {
            const unavailable = draft ?? key;
            if (unavailable) setFailed((current) => [...current, unavailable]);
          }} />
      ) : (
        <div className="cover__placeholder">
          <div className="film-frame" aria-hidden="true"><span /><span /><span /></div>
          {placeholder ?? t.library.placeholder}
        </div>
      )}
    </div>
  );
}
