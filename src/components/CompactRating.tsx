import { useLocale } from "../locales/locale";

export function CompactRating({ value, average = false }: { value: number | null; average?: boolean }) {
  const { t, formatRating } = useLocale();
  if (value === null) return <span className="compact-rating field-hint">{t.watch.noRating}</span>;
  const score = formatRating(value, average ? 2 : 1);
  return (
    <span className="compact-rating rating">
      <span className="visually-hidden">{average ? t.watch.averageValue(score) : t.watch.ratingValue(score)}</span>
      <span aria-hidden="true">★ {score}/10</span>
    </span>
  );
}
