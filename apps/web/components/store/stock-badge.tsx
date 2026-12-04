import { Badge, type BadgeProps } from "../ui";

const TONE = { ok: "success", low: "warning", out: "neutral" } as const satisfies Record<
  string,
  NonNullable<BadgeProps["tone"]>
>;

/** Existencias de un producto con el color de su nivel; el texto siempre lo dice también. */
export function StockBadge({
  level,
  text,
  className,
}: {
  level: keyof typeof TONE;
  text: string;
  className?: string;
}) {
  return (
    <Badge tone={TONE[level]} className={className} data-level={level}>
      {text}
    </Badge>
  );
}
